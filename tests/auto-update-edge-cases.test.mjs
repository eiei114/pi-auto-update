import assert from "node:assert/strict";
import test from "node:test";

import autoUpdate from "../extensions/auto-update.ts";

const STATUS_KEY = "pi-auto-update";

// The test command may itself run inside a Pi/intercom process, and CI or a
// developer shell may export these switches. Start every case from a known
// state and restore the inherited values afterwards.
const inheritedEnv = {
	PI_INTERCOM_SESSION_ID: process.env.PI_INTERCOM_SESSION_ID,
	PI_OFFLINE: process.env.PI_OFFLINE,
	PI_AUTO_UPDATE: process.env.PI_AUTO_UPDATE,
};
for (const key of Object.keys(inheritedEnv)) delete process.env[key];

test.after(() => {
	for (const [key, value] of Object.entries(inheritedEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

function setEnv(values) {
	const saved = new Map();
	for (const [key, value] of Object.entries(values)) {
		saved.set(key, process.env[key]);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	return () => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
}

function piInvocation(args) {
	if (process.platform !== "win32") return ["pi", ...args];
	const comSpec = process.env.ComSpec ?? process.env.COMSPEC ?? "cmd.exe";
	return [comSpec, "/d", "/s", "/c", ["pi", ...args].join(" ")];
}

function createCtx(overrides = {}) {
	const statuses = [];
	const notifications = [];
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
		...overrides,
	};
	return { ctx, statuses, notifications };
}

function createPi(exec) {
	const handlers = new Map();
	const commands = new Map();
	const calls = [];
	const options = [];
	const pi = {
		on(name, handler) {
			handlers.set(name, handler);
		},
		registerCommand(name, command) {
			commands.set(name, command);
		},
		exec(command, args, execOptions) {
			calls.push([command, ...args]);
			options.push(execOptions);
			return exec(command, args, calls.length);
		},
	};
	autoUpdate(pi);
	return { handlers, commands, calls, options };
}

// A quiet success by default: the completion summary only lists steps that
// printed a usable output line.
function ok(stdout = "") {
	return { stdout, stderr: "", code: 0, killed: false };
}

async function waitFor(predicate, label) {
	const deadline = Date.now() + 5000;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

test("PI_OFFLINE truthy values skip startup updates without calling pi", async () => {
	for (const value of ["1", "true", "yes"]) {
		const restore = setEnv({ PI_OFFLINE: value, PI_AUTO_UPDATE: undefined });
		try {
			const surface = createCtx();
			const harness = createPi(async () => ok());
			await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

			assert.equal(harness.calls.length, 0, `PI_OFFLINE=${value} must not exec pi`);
			assert.equal(surface.notifications.length, 1);
			assert.equal(surface.notifications[0][0], "Pi auto-update skipped: offline mode");
			assert.equal(surface.notifications[0][1], "info");
			assert.deepEqual(surface.statuses, []);
		} finally {
			restore();
		}
	}
});

test("PI_OFFLINE wins over PI_AUTO_UPDATE=1", async () => {
	const restore = setEnv({ PI_OFFLINE: "1", PI_AUTO_UPDATE: "1" });
	try {
		const surface = createCtx();
		const harness = createPi(async () => ok());
		await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

		assert.equal(harness.calls.length, 0);
		assert.equal(surface.notifications.at(-1)[0], "Pi auto-update skipped: offline mode");
	} finally {
		restore();
	}
});

test("PI_OFFLINE values that must not skip still run both update steps", async () => {
	for (const value of ["0", "no", "false", "NO", "", " ", "2", "truthy", "no-thanks", "1 ", undefined]) {
		const restore = setEnv({ PI_OFFLINE: value, PI_AUTO_UPDATE: undefined });
		try {
			const surface = createCtx();
			const harness = createPi(async () => ok());
			await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

			assert.deepEqual(
				harness.calls,
				[piInvocation(["update", "--extensions"]), piInvocation(["update"])],
				`PI_OFFLINE=${JSON.stringify(value)} must run both update steps`,
			);
			assert.deepEqual(surface.notifications, [["Pi extensions and Pi update checks completed", "info"]]);
			assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);
		} finally {
			restore();
		}
	}
});

test("PI_AUTO_UPDATE values that must not skip still run both update steps", async () => {
	// "off"/"OFF" do not match /^(0|false|no)$/i, so updates still run for them.
	for (const value of ["1", "yes", "true", "YES", "", " ", "2", "off-ish", "off", "OFF", undefined]) {
		const restore = setEnv({ PI_OFFLINE: undefined, PI_AUTO_UPDATE: value });
		try {
			const surface = createCtx();
			const harness = createPi(async () => ok());
			await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

			assert.deepEqual(
				harness.calls,
				[piInvocation(["update", "--extensions"]), piInvocation(["update"])],
				`PI_AUTO_UPDATE=${JSON.stringify(value)} must run both update steps`,
			);
			assert.deepEqual(surface.notifications, [["Pi extensions and Pi update checks completed", "info"]]);
			assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);
		} finally {
			restore();
		}
	}
});

test("uppercase switch values skip case-insensitively", async () => {
	for (const [key, value, reason] of [
		["PI_OFFLINE", "TRUE", "offline mode"],
		["PI_OFFLINE", "YES", "offline mode"],
		["PI_AUTO_UPDATE", "FALSE", "PI_AUTO_UPDATE is disabled"],
		["PI_AUTO_UPDATE", "NO", "PI_AUTO_UPDATE is disabled"],
	]) {
		const restore = setEnv({ PI_OFFLINE: undefined, PI_AUTO_UPDATE: undefined, [key]: value });
		try {
			const surface = createCtx();
			const harness = createPi(async () => ok());
			await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

			assert.equal(harness.calls.length, 0, `${key}=${value} must not exec pi`);
			assert.deepEqual(surface.notifications, [[`Pi auto-update skipped: ${reason}`, "info"]]);
			assert.deepEqual(surface.statuses, []);
		} finally {
			restore();
		}
	}
});

test("manual command still runs updates while offline", async () => {
	const restore = setEnv({ PI_OFFLINE: "1", PI_AUTO_UPDATE: undefined });
	try {
		const surface = createCtx();
		const harness = createPi(async () => ok());

		await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);
		assert.equal(harness.calls.length, 0);

		await harness.commands.get("auto-update-now").handler("", surface.ctx);
		assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	} finally {
		restore();
	}
});

test("dedups a concurrent manual run and clears inFlight after completion", async () => {
	const resolvers = [];
	let completeImmediately = false;
	const harness = createPi((_command, _args, _count) => {
		if (completeImmediately) return Promise.resolve(ok());
		return new Promise((resolve) => resolvers.push(resolve));
	});
	const surface = createCtx();

	const startup = harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);
	await waitFor(() => harness.calls.length === 1, "the first extensions exec call");
	assert.equal(resolvers.length, 1);

	// The manual command joins the in-flight startup run instead of starting a
	// second pair of update commands.
	const manual = harness.commands.get("auto-update-now").handler("", surface.ctx);
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.equal(harness.calls.length, 1, "a concurrent manual run must not exec pi on its own");

	resolvers[0](ok());
	await waitFor(() => harness.calls.length === 2, "the Pi update exec call");
	assert.equal(resolvers.length, 2);
	resolvers[1](ok());

	await Promise.all([startup, manual]);
	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.equal(surface.notifications.length, 2, "the join notice plus one shared completion notification");
	assert.equal(surface.notifications[0][0], "Pi auto-update is already running; this request joined it.");
	assert.equal(surface.notifications[1][0], "Pi extensions and Pi update checks completed");
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);

	// inFlight is cleared in .finally, so a later manual run executes again.
	completeImmediately = true;
	await harness.commands.get("auto-update-now").handler("", surface.ctx);
	assert.equal(harness.calls.length, 4);
	assert.equal(surface.notifications.length, 3);
});

test("startup and manual update requests share one in-flight run", async () => {
	const execResolvers = [];
	const harness = createPi(() => new Promise((resolve) => execResolvers.push(resolve)));
	const surface = createCtx();

	const outcomes = { startup: "pending", manual: "pending" };
	const finishStartup = harness.handlers
		.get("session_start")({ reason: "startup" }, surface.ctx)
		.then(() => (outcomes.startup = "settled"), (error) => (outcomes.startup = `rejected: ${error}`));

	// The startup run is paused inside its mocked extension exec.
	await waitFor(() => harness.calls.length === 1, "the startup extensions exec");
	assert.equal(execResolvers.length, 1);
	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"])]);
	assert.equal(outcomes.startup, "pending");

	// A manual request arriving mid-run must join that run, not start another.
	const finishManual = harness.commands
		.get("auto-update-now")
		.handler("", surface.ctx)
		.then(() => (outcomes.manual = "settled"), (error) => (outcomes.manual = `rejected: ${error}`));
	await new Promise((resolve) => setTimeout(resolve, 20));
	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"])], "the manual handler must not exec pi on its own");
	assert.equal(execResolvers.length, 1, "the manual handler must not start a second extension exec");
	assert.deepEqual(surface.notifications, [
		["Pi auto-update is already running; this request joined it.", "info"],
	], "the joined request is announced; the run itself notifies after it finishes");
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, "Updating extensions..."]);
	assert.deepEqual(outcomes, { startup: "pending", manual: "pending" }, "both callers await the shared run");

	// Resolve only the extension step: both callers stay pending for the Pi step.
	execResolvers[0](ok());
	await waitFor(() => harness.calls.length === 2, "the shared Pi exec");
	assert.equal(execResolvers.length, 2);
	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.deepEqual(outcomes, { startup: "pending", manual: "pending" }, "both callers await the shared run");
	execResolvers[1](ok());
	await Promise.all([finishStartup, finishManual]);

	assert.deepEqual(outcomes, { startup: "settled", manual: "settled" });
	assert.equal(execResolvers.length, 2, "exactly one extension exec and one Pi exec ran");
	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.deepEqual(surface.notifications, [
		["Pi auto-update is already running; this request joined it.", "info"],
		["Pi extensions and Pi update checks completed", "info"],
	]);
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined], "the shared run clears the status once");
	assert.equal(surface.statuses.filter(([, value]) => value === undefined).length, 1, "the status handoff happens once");
});

test("reports a rejected exec as a failure and still runs the Pi step", async () => {
	const longMessage = "timeout after 15 minutes ".repeat(20).trim();
	assert.ok(longMessage.length > 300);
	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) throw new Error(longMessage);
		return ok("already current");
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.equal(harness.calls.length, 2, "the Pi step still runs after a rejected extension step");
	assert.deepEqual(harness.calls[1], piInvocation(["update"]));
	assert.equal(surface.notifications.length, 1);
	const [message, level] = surface.notifications[0];
	assert.equal(level, "warning");
	assert.ok(message.startsWith("Pi auto-update failed\n"));
	assert.ok(message.includes(`extensions: ${longMessage.slice(0, 300)}`));
	assert.ok(!message.includes(longMessage.slice(0, 301)), "the failure detail is cut at 300 characters");
	assert.ok(!message.includes("Pi: exit"), "the successful Pi step contributes no failure line");
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);
});

test("runs every update step with the 15-minute timeout and the context cwd", { skip: process.platform === "win32" }, async () => {
	const surface = createCtx();
	const harness = createPi(async () => ok());

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(harness.calls, [["pi", "update", "--extensions"], ["pi", "update"]]);
	assert.deepEqual(harness.options, [
		{ cwd: surface.ctx.cwd, timeout: 900000 },
		{ cwd: surface.ctx.cwd, timeout: 900000 },
	]);
});

test("reports a terminated extension step as a failure and still runs the Pi step", async () => {
	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) return { ...ok(""), code: 1, killed: true };
		return ok();
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);
	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.deepEqual(surface.notifications, [[
		"Pi auto-update failed\nextensions: terminated after 15 minutes; run pi update --extensions from a shell to see where it stops",
		"warning",
	]]);
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);
});

test("reports a terminated Pi step as a failure after the extensions step ran", async () => {
	const harness = createPi(async (_command, _args, count) => {
		if (count === 2) return { ...ok(""), code: 1, killed: true };
		return ok();
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.deepEqual(surface.notifications, [[
		"Pi auto-update failed\nPi: terminated after 15 minutes; run pi update from a shell to see where it stops",
		"warning",
	]]);
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);
});

test("names the exec timeout that killed each step, so the number cannot go stale", async () => {
	const harness = createPi(async () => ({ ...ok(""), code: 143, killed: true }));
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	// Both steps are killed by the same UPDATE_TIMEOUT_MS that pi.exec receives,
	// so the message must quote that value rather than a hard-coded number.
	const [extensionsTimeout, piTimeout] = harness.options.map(({ timeout }) => timeout);
	assert.equal(extensionsTimeout, piTimeout);
	const minutes = extensionsTimeout / 60_000;
	assert.deepEqual(surface.notifications, [[
		"Pi auto-update failed\n" +
			`extensions: terminated after ${minutes} minutes; run pi update --extensions from a shell to see where it stops\n` +
			`Pi: terminated after ${minutes} minutes; run pi update from a shell to see where it stops`,
		"warning",
	]]);
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);
});

test("reports a non-Error rejection string as a failure", async () => {
	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) throw "exec rejected";
		return ok();
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.equal(harness.calls.length, 2);
	assert.equal(surface.notifications[0][0], "Pi auto-update failed\nextensions: exec rejected");
	assert.equal(surface.notifications[0][1], "warning");
});

test("defers a rejected Windows extension lock and still updates Pi", async (t) => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	Object.defineProperty(process, "platform", { value: "win32" });
	t.after(() => Object.defineProperty(process, "platform", platform));

	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) throw new Error("EBUSY: file in use");
		return ok();
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.deepEqual(surface.notifications, [[
		"Pi auto-update completed\nextensions: deferred — Windows package files are in use; close all Pi runtimes and run pi update --extensions from a shell",
		"info",
	]]);
});

test("reports Windows extension recovery instructions alongside the Pi result", async (t) => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	Object.defineProperty(process, "platform", { value: "win32" });
	t.after(() => Object.defineProperty(process, "platform", platform));

	const piFailure = { ...ok(""), stderr: "npm ERR! Pi update failed", code: 1 };
	const recovery = "close all Pi runtimes and run pi update --extensions from a shell";
	const cases = [
		{
			name: "package lock",
			intercomSession: undefined,
			extensionResult: { ...ok(""), stderr: "npm ERR! EBUSY: file in use", code: 1 },
			notice: `extensions: deferred — Windows package files are in use; ${recovery}`,
			expectedCalls: [piInvocation(["update", "--extensions"]), piInvocation(["update"])],
		},
		{
			name: "preflight skip",
			intercomSession: "active-session",
			notice: `extensions: skipped — an active pi-intercom runtime may keep extension package files locked; ${recovery}`,
			expectedCalls: [piInvocation(["update"])],
		},
	];

	for (const { name, intercomSession, extensionResult, notice, expectedCalls } of cases) {
		for (const piFailed of [false, true]) {
			await t.test(`${name}, Pi ${piFailed ? "fails" : "succeeds"}`, async (t) => {
				t.after(setEnv({ PI_INTERCOM_SESSION_ID: intercomSession }));
				const surface = createCtx();
				const harness = createPi(async (_command, _args, count) => {
					if (extensionResult && count === 1) return extensionResult;
					return piFailed ? piFailure : ok();
				});

				await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

				assert.deepEqual(harness.calls, expectedCalls);
				assert.deepEqual(surface.notifications, piFailed
					? [[`Pi auto-update failed\nPi: exit 1 — npm ERR! Pi update failed\n${notice}`, "warning"]]
					: [[`Pi auto-update completed\n${notice}`, "info"]]);
			});
		}
	}
});

test("uses the last non-empty stderr line for a failed Pi update", async () => {
	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) return ok();
		return {
			stdout: "stdout first line\nstdout last line",
			stderr: "warning: deprecated flag\n\r\n  npm ERR! boom  \r\n\r\n\r\n",
			code: 1,
			killed: false,
		};
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.equal(harness.calls.length, 2);
	assert.equal(surface.notifications[0][1], "warning");
	assert.ok(surface.notifications[0][0].includes("Pi: exit 1 — npm ERR! boom"));
	assert.ok(!surface.notifications[0][0].includes("deprecated flag"), "earlier stderr lines are not reported");
	assert.ok(!surface.notifications[0][0].includes("stdout last line"), "stderr wins over stdout");
	assert.ok(!surface.notifications[0][0].includes("extensions:"), "the successful extension step reports nothing");
});

test("falls back to stdout when stderr is empty and caps the detail", async () => {
	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) return ok();
		const detail = "y".repeat(400);
		return { stdout: `starting\n${detail}\r\n\r\n`, stderr: "", code: 2, killed: false };
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.ok(surface.notifications[0][0].includes(`Pi: exit 2 — ${"y".repeat(300)}`));
	assert.ok(!surface.notifications[0][0].includes("y".repeat(301)), "the detail is cut at 300 characters");
});

test("reports the last output line of each successful step in extensions then Pi order", async () => {
	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) return ok("Updating registry index\nupdated 2 extensions\r\n\r\n");
		return {
			stdout: "checking for updates\n",
			stderr: "warning: deprecated flag\n\r\n  Pi is already current  \r\n\r\n",
			code: 0,
			killed: false,
		};
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(surface.notifications, [[
		"Pi auto-update completed\nextensions: updated 2 extensions\nPi: Pi is already current",
		"info",
	]]);
	const [message] = surface.notifications[0];
	assert.ok(!message.includes("Updating registry index"), "earlier stdout lines are not reported");
	assert.ok(!message.includes("deprecated flag"), "earlier stderr lines are not reported");
	assert.deepEqual(surface.statuses.at(-1), [STATUS_KEY, undefined]);
});

test("lists only the successful steps that printed output", async () => {
	for (const verboseStep of [1, 2]) {
		const harness = createPi(async (_command, _args, count) =>
			count === verboseStep ? ok("already current") : ok());
		const surface = createCtx();

		await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

		const label = verboseStep === 1 ? "extensions" : "Pi";
		assert.deepEqual(surface.notifications, [[`Pi auto-update completed\n${label}: already current`, "info"]]);
	}
});

test("keeps the fixed completion sentence when both successful steps stay quiet", async () => {
	const harness = createPi(async () => ({ stdout: " \n\t\r\n\n", stderr: "\r\n  \n", code: 0, killed: false }));
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.equal(harness.calls.length, 2);
	assert.deepEqual(surface.notifications, [["Pi extensions and Pi update checks completed", "info"]]);
});

test("caps a long successful step line at 300 characters", async () => {
	const detail = "y".repeat(400);
	const harness = createPi(async (_command, _args, count) => {
		if (count === 1) return ok(`starting\n${detail}\r\n\r\n`);
		return ok();
	});
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(surface.notifications, [[`Pi auto-update completed\nextensions: ${"y".repeat(300)}`, "info"]]);
});

test("keeps whole emoji at the successful step line limit", async (t) => {
	const emoji = "🚀";
	for (const [label, padding, keepsFinalEmoji] of [
		["straddles the limit", 297, false],
		["ends at the limit", 296, true],
	]) {
		await t.test(label, async () => {
			const prefix = `${emoji}${"x".repeat(padding)}`;
			const detail = `${prefix}${emoji}trailing text`;
			const harness = createPi(async (_command, _args, count) => {
				if (count === 1) return ok();
				return ok(`earlier line\r\n  ${detail}  \r\n\r\n`);
			});
			const surface = createCtx();

			await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

			const expected = keepsFinalEmoji ? `${prefix}${emoji}` : prefix;
			assert.deepEqual(surface.notifications, [[`Pi auto-update completed\nPi: ${expected}`, "info"]]);
		});
	}
});

test("orders successful step summaries before notices", async (t) => {
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	Object.defineProperty(process, "platform", { value: "win32" });
	t.after(() => Object.defineProperty(process, "platform", platform));
	t.after(setEnv({ PI_INTERCOM_SESSION_ID: "active-session" }));

	const harness = createPi(async () => ok("already current"));
	const surface = createCtx();

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(harness.calls, [piInvocation(["update"])]);
	assert.deepEqual(surface.notifications, [[
		"Pi auto-update completed\nPi: already current\nextensions: skipped — an active pi-intercom runtime may keep extension package files locked; close all Pi runtimes and run pi update --extensions from a shell",
		"info",
	]]);
});

// A truncated failure line that splits a surrogate pair renders as a replacement
// glyph right before the recovery instruction the user has to read, so pin the
// pair from both sides. A split high half can also be the notification's last
// code unit, where no character follows it, so that position counts as lone too.
const LONE_HIGH_SURROGATE = /[\uD800-\uDBFF](?:[^\uDC00-\uDFFF]|$)/;
const LONE_LOW_SURROGATE = /(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

for (const failure of ["nonzero exit", "exec rejection"]) {
	test(`keeps whole emoji at the diagnostic limit (${failure})`, async (t) => {
		const emoji = "🚀";
		for (const [label, padding, keepsFinalEmoji] of [
			["straddles the limit", 297, false],
			["ends at the limit", 296, true],
		]) {
			await t.test(label, async () => {
				const prefix = `${emoji}${"x".repeat(padding)}`;
				const detail = `${prefix}${emoji}trailing text`;
				// Without this the case could pass by never reaching the limit.
				assert.ok(detail.length > 300);
				const harness = createPi(async (_command, _args, count) => {
					if (count === 1) return ok();
					if (failure === "exec rejection") throw new Error(detail);
					return { ...ok("stdout"), stderr: `earlier line\r\n  ${detail}  \r\n\r\n`, code: 1 };
				});
				const surface = createCtx();

				await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

				const [message] = surface.notifications[0];
				assert.ok(!LONE_HIGH_SURROGATE.test(message), `${label}: the failure line splits an emoji pair`);
				assert.ok(!LONE_LOW_SURROGATE.test(message), `${label}: the failure line splits an emoji pair`);
				const step = failure === "nonzero exit" ? "Pi: exit 1 — " : "Pi: ";
				const expected = keepsFinalEmoji ? `${prefix}${emoji}` : prefix;
				assert.deepEqual(surface.notifications, [[`Pi auto-update failed\n${step}${expected}`, "warning"]]);
			});
		}
	});
}

// `extensions/auto-update.ts` guards the notification block in `runUpdates`
// with `if (!ctx.hasUI) return;`, placed after the step loop and its `finally`.
// A headless session must still run both update steps and still report progress
// through `ctx.ui.setStatus`, which the guard deliberately does not cover.
const NO_UI_STATUSES = [
	[STATUS_KEY, "Updating extensions..."],
	[STATUS_KEY, "Updating Pi..."],
	[STATUS_KEY, undefined],
];

test("runs updates without touching the UI when ctx.hasUI is false", async () => {
	const surface = createCtx({ hasUI: false });
	const harness = createPi(async () => ok());

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.deepEqual(surface.notifications, []);
	assert.deepEqual(surface.statuses, NO_UI_STATUSES);
});

test("skips the notification but records the status handoff when hasUI is false and updates fail", async () => {
	const surface = createCtx({ hasUI: false });
	const harness = createPi(async () => ({ stdout: "", stderr: "offline", code: 1, killed: false }));

	await harness.handlers.get("session_start")({ reason: "startup" }, surface.ctx);

	assert.deepEqual(harness.calls, [piInvocation(["update", "--extensions"]), piInvocation(["update"])]);
	assert.deepEqual(surface.notifications, []);
	assert.deepEqual(surface.statuses, NO_UI_STATUSES);
});
