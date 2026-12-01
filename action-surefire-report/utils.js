const glob = require('@actions/glob');
const core = require('@actions/core');
const fs = require('fs');
const { XMLParser, XMLValidator } = require('fast-xml-parser');

const xmlParser = new XMLParser({
    // keep element order and mixed content, like a DOM
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: '',
    // keep values as raw strings; entities are decoded below
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    processEntities: false,
    cdataPropName: '#cdata'
});

const decodeEntities = value => value.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(lt|gt|amp|quot|apos));/g, (match, dec, hex, named) => {
    if (named) return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[named];
    return String.fromCodePoint(parseInt(dec ?? hex, dec ? 10 : 16));
});

// helpers for the preserveOrder tree: each node is { <tag>: [children], ':@': { attributes } }
const tagName = node => Object.keys(node).find(key => key !== ':@');
const children = node => node[tagName(node)] || [];
const childrenNamed = (node, names) => children(node).filter(child => names.includes(tagName(child)));
// as in XML attribute-value normalization, literal tabs and newlines become spaces, escaped ones are kept
const attribute = (node, name) => {
    const value = node[':@']?.[name];
    return value === undefined ? undefined : decodeEntities(value.replace(/\r\n|[\t\n\r]/g, ' '));
};
const text = node => {
    if ('#text' in node) return decodeEntities(String(node['#text']));
    if ('#cdata' in node) return node['#cdata'].map(child => String(child['#text'])).join('');
    return children(node).map(text).join('');
};
const findAll = (nodes, name) => nodes.flatMap(node => [
    ...(tagName(node) === name ? [node] : []),
    ...(Array.isArray(node[tagName(node)]) ? findAll(node[tagName(node)], name) : [])
]);

const resolveFileAndLine = (file, classname, output, isFilenameInOutput) => {
    // extract filename from classname and remove suffix
    let filename;
    let filenameWithPackage;
    if (isFilenameInOutput) {
        filename = output.split(':')[0].trim();
        filenameWithPackage = filename
    } else {
        filename = file ? file : classname.split('.').slice(-1)[0].split('(')[0];
        filenameWithPackage = classname.replace(/\./g, "/");
    }
    const matches = output.match(new RegExp(`${filename}.*?:\\d+`, 'g'));
    if (!matches) return { filename: filename, filenameWithPackage: filenameWithPackage, line: 1 };

    const [lastItem] = matches.slice(-1);
    const [, line] = lastItem.split(':');
    core.debug(`Resolved file ${filenameWithPackage} with name ${filename} and line ${line}`);

    return { filename, filenameWithPackage, line: parseInt(line) };
};

const resolvePath = async filenameWithPackage => {
    if (!filenameWithPackage) {
        return '';
    }
    core.debug(`Resolving path for ${filenameWithPackage}`);
    const globber = await glob.create([`**/${filenameWithPackage}.*`, `**/${filenameWithPackage}`].join('\n'), { followSymbolicLinks: false });
    const results = await globber.glob();
    core.debug(`Matched files: ${results}`);
    const searchPath = globber.getSearchPaths()[0];

    let path = '';
    if (results.length) {
        // skip various temp folders
        const found = results.find(r => !r.includes('__pycache__') && !r.endsWith('.class'));
        if (found) path = found.slice(searchPath.length + 1);
        else path = filenameWithPackage;
    } else {
        path = filenameWithPackage;
    }
    core.debug(`Resolved path: ${path}`);

    // canonicalize to make windows paths use forward slashes
    const canonicalPath = path.replace(/\\/g, '/');
    core.debug(`Canonical path: ${canonicalPath}`);

    return canonicalPath;
};

async function parseFile(file, isFilenameInStackTrace) {
    core.debug(`Parsing file ${file}`);
    let count = 0;
    let skipped = 0;
    let annotations = [];

    const data = await fs.promises.readFile(file);

    // XMLParser is lenient, so check well-formedness first: a truncated or broken report
    // must fail the step, as it did with libxmljs, rather than produce partial results
    const xml = data.toString();
    const validation = XMLValidator.validate(xml);
    if (validation !== true) {
        throw new Error(`${file}: ${validation.err.msg} (line ${validation.err.line})`);
    }
    const report = xmlParser.parse(xml);
    const testsuites = findAll(report, 'testsuite');

    for (const testsuite of testsuites) {
        const testcases = childrenNamed(testsuite, ['testcase']);
        for (const testcase of testcases) {
            count++;
            skipped += childrenNamed(testcase, ['skipped']).length;
            let failures = childrenNamed(testcase, ['failure', 'flakyFailure', 'error']);
            if (failures.length == 0) {
                continue;
            }
            const stackTrace = failures.map(failure => text(failure)).join('').trim();
            const message = (
                failures.map(failure => attribute(failure, 'message')).join('') ||
                stackTrace.split('\n').slice(0, 2).join('\n')
            ).trim();

            const { filename, filenameWithPackage, line } = resolveFileAndLine(
                attribute(testcase, 'file') || '',
                attribute(testcase, 'classname') || '',
                stackTrace,
                isFilenameInStackTrace
            );

            const path = await resolvePath(filenameWithPackage);
            const title = `${filename}.${attribute(testcase, 'name')}`;
            core.info(`${path}:${line} | ${message.replace(/\n/g, ' ')}`);

            annotations.push({
                path,
                start_line: line,
                end_line: line,
                start_column: 0,
                end_column: 0,
                annotation_level: 'failure',
                title,
                message,
                raw_details: stackTrace
            });
        }
    }
    return { count, skipped, annotations };
}

const parseTestReports = async (reportPaths, isFilenameInStackTrace) => {
    const globber = await glob.create(reportPaths, { followSymbolicLinks: false });
    let annotations = [];
    let count = 0;
    let skipped = 0;
    for await (const file of globber.globGenerator()) {
        const { count: c, skipped: s, annotations: a } = await parseFile(file, isFilenameInStackTrace);
        if (c === 0) continue;
        count += c;
        skipped += s;
        annotations = annotations.concat(a);
    }
    return { count, skipped, annotations };
};

module.exports = { resolveFileAndLine, resolvePath, parseFile, parseTestReports };
