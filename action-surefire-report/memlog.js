// Test-only: log peak memory and run time when the action exits.
const start = Date.now();
process.on('exit', () => {
    const peakMb = Math.round(process.resourceUsage().maxRSS / 1024);
    console.log(`::notice title=surefire memory (node ${process.version})::peak RSS ${peakMb} MB, ${((Date.now() - start) / 1000).toFixed(1)} s`);
});
