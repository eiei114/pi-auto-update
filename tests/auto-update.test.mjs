import assert from "node:assert/strict";
import test from "node:test";

import autoUpdate from "../extensions/auto-update.ts";

// The test command may itself run inside a Pi/intercom process. Keep the
// default cases deterministic; the dedicated Windows test sets this signal.
const inheritedIntercomSessionId = process.env.PI_INTERCOM_SESSION_ID;
delete process.env.PI_INTERCOM_SESSION_ID;

test.after(() => {
	if (inheritedIntercomSessionId === undefined) delete process.env.PI_INTERCOM_SESSION_ID;
	else process.env.PI_INTERCOM_SESSION_ID = inheritedIntercomSessionId;
});

function createHarness(results = []) {
	const handlers = new Map();
	const commands = new Map();
	const calls = [];
	const statuses = [];
	const notifications = [];

	const pi = {
		on(name, handler) {
			handlers.set(name, handler);
		},
		registerCommand(name, command) {
			commands.set(name, command);
		},
		async exec(command, args) {
			calls.push([command, ...args]);
			return results.shift() ?? { stdout: "ok", stderr: "", code: 0, killed: false };
		},
	};

	const ctx = {
		cwd: "/tmp/project",
		hasUI: true,
		ui: {
			setStatus(key, value) {
				statuses.push([key, value]);
			},
			notify(message, level) {
				notifications.push([message, level]);
			},
		},
	};

	autoUpdate(pi);
	return { handlers, commands, calls, statuses, notifications, ctx };
}

test("runs extension update before Pi update on startup", async () => {
	const harness = createHarness();
	await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

	const expectedCalls =
		process.platform === "win32"
			? [
					[process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe", "/d", "/s", "/c", "pi update --extensions"],
					[process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe", "/d", "/s", "/c", "pi update"],
				]
			: [
					["pi", "update", "--extensions"],
					["pi", "update"],
				];
	assert.deepEqual(harness.calls, expectedCalls);
	assert.deepEqual(harness.statuses.at(-1), ["pi-auto-update", undefined]);
	assert.match(harness.notifications.at(-1)[0], /completed/);
});

test("invokes the Windows Pi shim through the command processor", async () => {
	const originalPlatform = process.platform;
	const originalComSpec = process.env.ComSpec;
	Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
	process.env.ComSpec = "C:\\Windows\\System32\\cmd.exe";

	try {
		const harness = createHarness();
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.calls, [
			["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", "pi update --extensions"],
			["C:\\Windows\\System32\\cmd.exe", "/d", "/s", "/c", "pi update"],
		]);
	} finally {
		Object.defineProperty(process, "platform", { configurable: true, value: originalPlatform });
		if (originalComSpec === undefined) delete process.env.ComSpec;
		else process.env.ComSpec = originalComSpec;
	}
});

test("skips the Windows extension update while intercom is active", async () => {
	const originalPlatform = process.platform;
	const originalSessionId = process.env.PI_INTERCOM_SESSION_ID;
	Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
	process.env.PI_INTERCOM_SESSION_ID = "session-123";

	try {
		const harness = createHarness();
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.calls, [
			[process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe", "/d", "/s", "/c", "pi update"],
		]);
		assert.match(harness.notifications.at(-1)[0], /extensions: skipped/);
		assert.equal(harness.notifications.at(-1)[1], "info");
	} finally {
		Object.defineProperty(process, "platform", { configurable: true, value: originalPlatform });
		if (originalSessionId === undefined) delete process.env.PI_INTERCOM_SESSION_ID;
		else process.env.PI_INTERCOM_SESSION_ID = originalSessionId;
	}
});

test("does not rerun for replacement session events", async () => {
	const harness = createHarness();
	for (const reason of ["reload", "new", "resume", "fork"]) {
		await harness.handlers.get("session_start")({ reason }, harness.ctx);
	}
	assert.deepEqual(harness.calls, []);
});

test("skips startup updates when PI_AUTO_UPDATE is disabled", async () => {
	const original = process.env.PI_AUTO_UPDATE;
	process.env.PI_AUTO_UPDATE = "0";
	try {
		const harness = createHarness();
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);
		assert.deepEqual(harness.calls, []);
		assert.match(harness.notifications.at(-1)[0], /disabled/);
	} finally {
		if (original === undefined) delete process.env.PI_AUTO_UPDATE;
		else process.env.PI_AUTO_UPDATE = original;
	}
});

test("continues after a failed extension update", async () => {
	const harness = createHarness([
		{ stdout: "", stderr: "registry unavailable", code: 1, killed: false },
		{ stdout: "already current", stderr: "", code: 0, killed: false },
	]);
	await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

	assert.equal(harness.calls.length, 2);
	assert.match(harness.notifications.at(-1)[0], /extensions: exit 1/);
	assert.equal(harness.notifications.at(-1)[1], "warning");
});

test("defers a Windows package lock failure and continues with Pi update", async () => {
	const originalPlatform = process.platform;
	Object.defineProperty(process, "platform", { configurable: true, value: "win32" });

	try {
		const harness = createHarness([
			{
				stdout: "",
				stderr: "npm ERR! code EBUSY\nnpm ERR! exit code 4294963214",
				code: 1,
				killed: false,
			},
			{ stdout: "already current", stderr: "", code: 0, killed: false },
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.equal(harness.calls.length, 2);
		assert.deepEqual(harness.calls[1], [
			process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe",
			"/d",
			"/s",
			"/c",
			"pi update",
		]);
		assert.match(harness.notifications.at(-1)[0], /extensions: deferred/);
		assert.equal(harness.notifications.at(-1)[1], "info");
	} finally {
		Object.defineProperty(process, "platform", { configurable: true, value: originalPlatform });
	}
});

test("defers a standalone Windows -4082 package lock failure", async () => {
	const originalPlatform = process.platform;
	Object.defineProperty(process, "platform", { configurable: true, value: "win32" });

	try {
		const harness = createHarness([
			{ stdout: "", stderr: "npm ERR! exit code -4082", code: 1, killed: false },
			{ stdout: "already current", stderr: "", code: 0, killed: false },
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.calls[1], [
			process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe",
			"/d",
			"/s",
			"/c",
			"pi update",
		]);
		assert.match(harness.notifications.at(-1)[0], /extensions: deferred/);
		assert.equal(harness.notifications.at(-1)[1], "info");
	} finally {
		Object.defineProperty(process, "platform", { configurable: true, value: originalPlatform });
	}
});

// Both update steps the extension runs, in the order runUpdates uses them.
const UPDATE_STEPS = [
	{ label: "extensions", args: ["update", "--extensions"] },
	{ label: "Pi", args: ["update"] },
];

const EXTENSIONS_LOCK_NOTICE =
	"extensions: deferred — Windows package files are in use; close all Pi runtimes and run pi update --extensions from a shell";
const PI_LOCK_NOTICE = "Pi: deferred — Windows Pi files are in use; close all Pi runtimes and run pi update from a shell";

function useWindowsPlatform() {
	const originalPlatform = process.platform;
	Object.defineProperty(process, "platform", { configurable: true, value: "win32" });
	return () => Object.defineProperty(process, "platform", { configurable: true, value: originalPlatform });
}

function windowsPiInvocation(args) {
	return [process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe", "/d", "/s", "/c", ["pi", ...args].join(" ")];
}

test("defers a locked Windows Pi update after the extensions step ran", async () => {
	const restorePlatform = useWindowsPlatform();

	try {
		const harness = createHarness([
			{ stdout: "already current", stderr: "", code: 0, killed: false },
			{ stdout: "", stderr: "npm ERR! code EBUSY\nnpm ERR! exit code 4294963214", code: 1, killed: false },
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.calls, [
			windowsPiInvocation(["update", "--extensions"]),
			windowsPiInvocation(["update"]),
		]);
		assert.deepEqual(harness.notifications.at(-1), [
			`Pi auto-update completed\nextensions: already current\n${PI_LOCK_NOTICE}`,
			"info",
		]);
	} finally {
		restorePlatform();
	}
});

test("defers a rejected Windows Pi lock instead of failing the run", async () => {
	const restorePlatform = useWindowsPlatform();

	try {
		const harness = createHarness([
			{ stdout: "already current", stderr: "", code: 0, killed: false },
			Promise.reject(new Error("EBUSY: resource busy or locked, rename pi")),
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.calls, [
			windowsPiInvocation(["update", "--extensions"]),
			windowsPiInvocation(["update"]),
		]);
		assert.deepEqual(harness.notifications.at(-1), [
			`Pi auto-update completed\nextensions: already current\n${PI_LOCK_NOTICE}`,
			"info",
		]);
	} finally {
		restorePlatform();
	}
});

test("reports a locked extensions step and a failing Pi step together", async () => {
	const restorePlatform = useWindowsPlatform();

	try {
		const harness = createHarness([
			{ stdout: "", stderr: "npm ERR! code EBUSY", code: 1, killed: false },
			{ stdout: "", stderr: "npm ERR! Pi update failed", code: 1, killed: false },
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.calls, [
			windowsPiInvocation(["update", "--extensions"]),
			windowsPiInvocation(["update"]),
		]);
		assert.deepEqual(harness.notifications.at(-1), [
			`Pi auto-update failed\nPi: exit 1 — npm ERR! Pi update failed\n${EXTENSIONS_LOCK_NOTICE}`,
			"warning",
		]);
	} finally {
		restorePlatform();
	}
});

test("defers both locked Windows steps with the extensions notice first", async () => {
	const restorePlatform = useWindowsPlatform();

	try {
		const harness = createHarness([
			{ stdout: "", stderr: "npm ERR! exit code -4082", code: 1, killed: false },
			{ stdout: "", stderr: "npm ERR! exit code 4294963214", code: 1, killed: false },
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.calls, [
			windowsPiInvocation(["update", "--extensions"]),
			windowsPiInvocation(["update"]),
		]);
		assert.deepEqual(harness.notifications.at(-1), [
			`Pi auto-update completed\n${EXTENSIONS_LOCK_NOTICE}\n${PI_LOCK_NOTICE}`,
			"info",
		]);
	} finally {
		restorePlatform();
	}
});

test("keeps a non-lock Windows Pi failure as a generic exit failure", async () => {
	const restorePlatform = useWindowsPlatform();

	try {
		const harness = createHarness([
			{ stdout: "already current", stderr: "", code: 0, killed: false },
			{ stdout: "", stderr: "npm ERR! code ENOTFOUND registry lookup failed", code: 1, killed: false },
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.notifications.at(-1), [
			"Pi auto-update failed\nextensions: already current\nPi: exit 1 — npm ERR! code ENOTFOUND registry lookup failed",
			"warning",
		]);
		assert.ok(!harness.notifications.at(-1)[0].includes("deferred"));
	} finally {
		restorePlatform();
	}
});

test("keeps a Windows Pi failure whose path contains -4082 as a generic failure", async () => {
	const restorePlatform = useWindowsPlatform();

	try {
		const harness = createHarness([
			{ stdout: "already current", stderr: "", code: 0, killed: false },
			{
				stdout: "",
				stderr: "npm ERR! path C:\\Users\\dev-4082\\AppData\\Roaming\\npm\\pi\nnpm ERR! code ENOENT",
				code: 1,
				killed: false,
			},
		]);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.deepEqual(harness.notifications.at(-1), [
			"Pi auto-update failed\nextensions: already current\nPi: exit 1 — npm ERR! code ENOENT",
			"warning",
		]);
		assert.ok(!harness.notifications.at(-1)[0].includes("deferred"));
		assert.ok(!harness.notifications.at(-1)[0].includes(PI_LOCK_NOTICE));
	} finally {
		restorePlatform();
	}
});

// A partial run must keep the successful step's line, or the user cannot tell
// whether that step ran at all. Successes stay ahead of failures, in the same
// extensions-then-Pi order and `label: line` shape the completion branch uses.
for (const succeededStep of UPDATE_STEPS) {
	const failedStep = UPDATE_STEPS.find((step) => step.label !== succeededStep.label);

	test(`keeps the ${succeededStep.label} success line when the ${failedStep.label} step fails`, async () => {
		const succeeded = { stdout: "already current", stderr: "", code: 0, killed: false };
		const failed = { stdout: "", stderr: "npm ERR! code ENOTFOUND registry lookup failed", code: 1, killed: false };
		const harness = createHarness(
			succeededStep.label === "extensions" ? [succeeded, failed] : [failed, succeeded],
		);
		await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

		assert.equal(harness.calls.length, 2);
		assert.deepEqual(harness.notifications.at(-1), [
			`Pi auto-update failed\n${succeededStep.label}: already current\n` +
				`${failedStep.label}: exit 1 — npm ERR! code ENOTFOUND registry lookup failed`,
			"warning",
		]);
	});
}

// The lock notice must name the recovery command for the locked step itself,
// derived from step.args so a future argument change cannot leave a stale literal.
function recoveryCommand(step) {
	return `run pi ${step.args.join(" ")} from a shell`;
}

for (const step of UPDATE_STEPS) {
	for (const lockPath of ["exit code", "rejected exec"]) {
		test(`names only the ${step.label} recovery command when that step hits a Windows lock (${lockPath})`, async () => {
			const restorePlatform = useWindowsPlatform();

			try {
				const locked =
					lockPath === "exit code"
						? { stdout: "", stderr: "npm ERR! code EBUSY", code: 1, killed: false }
						: Promise.reject(new Error("EBUSY: resource busy or locked"));
				const succeeded = { stdout: "already current", stderr: "", code: 0, killed: false };
				const harness = createHarness(
					step.label === "extensions" ? [locked, succeeded] : [succeeded, locked],
				);
				await harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);

				assert.deepEqual(harness.calls, UPDATE_STEPS.map((s) => windowsPiInvocation(s.args)));
				const [message, level] = harness.notifications.at(-1);
				assert.equal(level, "info");
				assert.ok(message.includes(`${step.label}: deferred`), `the ${step.label} step is deferred`);
				assert.ok(message.includes(recoveryCommand(step)), `names "${recoveryCommand(step)}"`);
				for (const other of UPDATE_STEPS.filter((s) => s.label !== step.label)) {
					assert.ok(
						!message.includes(recoveryCommand(other)),
						`must not name the ${other.label} command "${recoveryCommand(other)}"`,
					);
				}
			} finally {
				restorePlatform();
			}
		});
	}
}

test("manual command runs updates even when automatic updates are disabled", async () => {
	const harness = createHarness();
	await harness.commands.get("auto-update-now").handler("", harness.ctx);
	assert.equal(harness.calls.length, 2);
});

const USAGE_NOTICE = "auto-update-now takes no arguments; it runs pi update --extensions then pi update";

test("manual command rejects arguments the command does not implement", async () => {
	const harness = createHarness();
	const handler = harness.commands.get("auto-update-now").handler;

	for (const args of ["--extensions", "extensions", "  --extensions  ", "update"]) {
		await handler(args, harness.ctx);
	}

	// Nothing ran: no pi.exec call, no status handoff, no joined run.
	assert.deepEqual(harness.calls, []);
	assert.deepEqual(harness.statuses, []);
	assert.deepEqual(
		harness.notifications,
		Array.from({ length: 4 }, () => [USAGE_NOTICE, "info"]),
	);
	assert.ok(USAGE_NOTICE.length < 300, "the usage line stays inside the failure-line bound");
});

test("a headless session refuses arguments without notifying anything", async () => {
	const harness = createHarness();
	harness.ctx.hasUI = false;

	await harness.commands.get("auto-update-now").handler("--extensions", harness.ctx);

	assert.deepEqual(harness.calls, []);
	assert.deepEqual(harness.notifications, []);
	assert.deepEqual(harness.statuses, []);
});

const JOIN_NOTICE = "Pi auto-update is already running; this request joined it.";

test("joining a pending startup run notifies without starting a second update", async () => {
	let releaseExtensionsStep;
	const extensionsStepGate = new Promise((resolve) => {
		releaseExtensionsStep = resolve;
	});
	const harness = createHarness([
		extensionsStepGate.then(() => ({ stdout: "extensions current", stderr: "", code: 0, killed: false })),
		{ stdout: "already current", stderr: "", code: 0, killed: false },
	]);

	const startup = harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);
	// inFlight is set synchronously, so the command joins the pending startup run.
	const joined = harness.commands.get("auto-update-now").handler("", harness.ctx);

	assert.deepEqual(harness.notifications, [[JOIN_NOTICE, "info"]]);

	releaseExtensionsStep();
	await Promise.all([startup, joined]);

	assert.equal(harness.calls.length, 2);
	assert.deepEqual(harness.notifications, [
		[JOIN_NOTICE, "info"],
		["Pi auto-update completed\nextensions: extensions current\nPi: already current", "info"],
	]);
});

test("a joined command resolves with the running update and surfaces its rejection", async () => {
	let releaseExtensionsStep;
	const extensionsStepGate = new Promise((resolve) => {
		releaseExtensionsStep = resolve;
	});
	const harness = createHarness([
		extensionsStepGate.then(() => ({ stdout: "ok", stderr: "", code: 0, killed: false })),
	]);
	const startup = harness.handlers.get("session_start")({ reason: "startup" }, harness.ctx);
	const joined = harness.commands.get("auto-update-now").handler("", harness.ctx);
	releaseExtensionsStep();
	assert.deepEqual(await Promise.all([startup, joined]), [undefined, undefined]);
	assert.equal(harness.notifications.filter(([message]) => message === JOIN_NOTICE).length, 1);

	// A run that rejects (here the status cleanup throws) must reject both callers.
	const rejecting = createHarness();
	rejecting.ctx.ui.setStatus = (key, value) => {
		rejecting.statuses.push([key, value]);
		if (value === undefined) throw new Error("status bar unavailable");
	};
	const failingStartup = rejecting.handlers.get("session_start")({ reason: "startup" }, rejecting.ctx);
	const failingJoined = rejecting.commands.get("auto-update-now").handler("", rejecting.ctx);
	const expected = { message: "status bar unavailable" };
	await assert.rejects(failingStartup, expected);
	await assert.rejects(failingJoined, expected);
	assert.equal(rejecting.calls.length, 2);
});

test("no join notice is emitted when no update is in flight", async () => {
	const harness = createHarness();
	await harness.commands.get("auto-update-now").handler("", harness.ctx);
	assert.equal(harness.calls.length, 2);
	assert.ok(harness.notifications.every(([message]) => !message.includes("already running")));
});
