import assert from "node:assert/strict";
import test from "node:test";

import { getPiCommandInvocation } from "../extensions/auto-update.ts";

// Both update steps the extension runs, in the order runUpdates uses them.
const UPDATE_STEPS = [
	{ label: "extensions", args: ["update", "--extensions"] },
	{ label: "Pi", args: ["update"] },
];

const SUPPLIED_CMD = "C:\\Windows\\System32\\cmd.exe";

function windowsShellLayout(args) {
	return ["/d", "/s", "/c", ["pi", ...args].join(" ")];
}

// Platform and command-processor arguments are always passed explicitly, so no
// case reads process.platform or ComSpec/COMSPEC from the environment. Only the
// helper is called: no session handler runs, no command is spawned and no
// environment value is written.
//
// A blank value is "" rather than `undefined`, because `undefined` re-enters the
// helper's default parameter and would read the ambient environment.
const windowsCases = [
	{ name: "blank command processor falls back to cmd.exe", comSpec: "" },
	{ name: "supplied command processor path is the executable", comSpec: SUPPLIED_CMD },
];

for (const { name, comSpec } of windowsCases) {
	test(name, () => {
		const expectedCommand = comSpec === "" ? "cmd.exe" : comSpec;
		for (const step of UPDATE_STEPS) {
			const invocation = getPiCommandInvocation(step.args, "win32", comSpec);
			assert.equal(invocation.command, expectedCommand, `${step.label} step command`);
			assert.deepEqual(invocation.args, windowsShellLayout(step.args), `${step.label} step args`);
		}
	});
}

test("the Windows /d /s /c layout is exact for both update steps", () => {
	assert.deepEqual(getPiCommandInvocation(["update", "--extensions"], "win32", "cmd.exe"), {
		command: "cmd.exe",
		args: ["/d", "/s", "/c", "pi update --extensions"],
	});
	assert.deepEqual(getPiCommandInvocation(["update"], "win32", "cmd.exe"), {
		command: "cmd.exe",
		args: ["/d", "/s", "/c", "pi update"],
	});
});

for (const platform of ["linux", "darwin", "aix"]) {
	test(`the ${platform} path invokes pi directly with the input argument array`, () => {
		for (const step of UPDATE_STEPS) {
			// A Windows command processor is supplied but must be ignored off Windows.
			const invocation = getPiCommandInvocation(step.args, platform, SUPPLIED_CMD);
			assert.equal(invocation.command, "pi", `${step.label} step command`);
			assert.deepEqual(invocation.args, step.args, `${step.label} step args are passed through unchanged`);
			assert.equal(invocation.args.includes("/d"), false, `${step.label} step adds no shell flags`);
		}
	});
}
