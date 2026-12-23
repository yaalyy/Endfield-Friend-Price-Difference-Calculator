export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Polls until check() returns a truthy value; resolves to null after the timeout.
export async function until(check, { timeout = 60000, interval = 100 } = {}) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
        const value = check();
        if (value) {
            return value;
        }
        await wait(interval);
    }
    return null;
}

export function createReporter() {
    const lines = [];
    const output = document.getElementById('out');
    const record = (line) => {
        lines.push(line);
        output.textContent = lines.join('\n');
    };
    const ok = (condition, message) => record((condition ? 'ok   ' : 'FAIL ') + message);
    // Indented lines are shown with -v but are neither passes nor failures.
    const note = (message) => record('     ' + message);
    const expect = (actual, expected) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            throw new Error(
                'expected ' + JSON.stringify(expected) + ' got ' + JSON.stringify(actual)
            );
        }
    };
    const test = (name, check) => {
        try {
            check();
            ok(true, name);
        } catch (error) {
            record('FAIL ' + name + ' :: ' + error.message);
        }
    };
    const asyncTest = async (name, check) => {
        try {
            await check();
            ok(true, name);
        } catch (error) {
            record('FAIL ' + name + ' :: ' + error.message);
        }
    };
    const run = async (name, suite) => {
        try {
            await suite();
        } catch (error) {
            record('ERROR ' + name + ': ' + (error.stack || error));
        }
    };
    const finish = () => {
        const failures = lines.filter((line) => /^(FAIL|ERROR)/.test(line)).length;
        const passes = lines.filter((line) => line.startsWith('ok ')).length;
        const result =
            lines.join('\n') + '\n' + (failures ? 'FAILED ' + failures : 'ALL PASSED ' + passes);
        output.textContent = result;
        // serve.py keeps the last result in tests/.last-result.txt for manual runs.
        fetch('/result', { method: 'POST', body: result }).catch(() => {});
    };
    return { ok, note, expect, test, asyncTest, run, finish };
}

// Both the aggregate page and a selected suite use the same reporting protocol.
export async function runSuites(suites) {
    const reporter = createReporter();
    const selected = new URLSearchParams(window.location.search).get('suite');
    const names = selected ? [selected] : Object.keys(suites);
    for (const name of names) {
        await reporter.run(name, async () => {
            if (!Object.hasOwn(suites, name)) {
                throw new Error('Unknown suite: ' + name);
            }
            await suites[name](reporter);
        });
    }
    reporter.finish();
}

// Runs each scenario separately so one exception reports one ERROR and the rest still run.
export async function runScenarios(reporter, scenarios) {
    for (const [name, scenario] of Object.entries(scenarios)) {
        await reporter.run(name, scenario);
    }
}
