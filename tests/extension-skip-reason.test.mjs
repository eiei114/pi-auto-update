import assert from "node:assert/strict";
import test from "node:test";

import { getExtensionUpdateSkipReason } from "../extensions/auto-update.ts";

const INTERCOM_SESSION_ID_ENV = "PI_INTERCOM_SESSION_ID";
const INTERCOM_REASON =
	"an active pi-intercom runtime may keep extension package files locked";

// Platform and environment arguments are always passed explicitly, so no case
// reads process.platform or the ambient environment (a blank environment is
// `{}` rather than `undefined`, which would re-enter the helper's defaults).
// Only the helper is called: no Pi session, no `pi.exec`, no npm.
function envWith(value) {
	return value === undefined ? {} : { [INTERCOM_SESSION_ID_ENV]: value };
}

test("every non-Windows platform skips nothing, even with an intercom session id", () => {
	const envs = [
		envWith(undefined),
		envWith(""),
		envWith("   "),
		envWith("session-123"),
		envWith("  session-123  "),
	];
	for (const platform of ["linux", "darwin", "aix"]) {
		for (const env of envs) {
			assert.equal(
				getExtensionUpdateSkipReason(platform, env),
				undefined,
				`${platform} with ${JSON.stringify(env)}`,
			);
		}
	}
});

test("Windows skips nothing without an active intercom session id", () => {
	for (const value of [undefined, "", "   ", "\t", "\n"]) {
		const env = envWith(value);
		assert.equal(getExtensionUpdateSkipReason("win32", env), undefined, JSON.stringify(env));
	}
});

test("Windows returns the exact skipped-notice sentence for a real session id", () => {
	for (const value of ["session-123", " active-session ", "x"]) {
		assert.equal(getExtensionUpdateSkipReason("win32", envWith(value)), INTERCOM_REASON, value);
	}
});

test("the reason is the sentence the extension surfaces in its skipped notice", () => {
	// The handler builds `extensions: skipped — ${reason}; <recovery>`, so the
	// returned value must be exactly that inner sentence, with no padding.
	assert.equal(INTERCOM_REASON.trim(), INTERCOM_REASON);
	assert.equal(INTERCOM_REASON.includes("; "), false);
});

test("the helper never writes to the environment it is given", () => {
	const env = Object.freeze({ [INTERCOM_SESSION_ID_ENV]: "  active-session  ", PI_OFFLINE: "0" });
	const before = Object.entries(env).sort();

	assert.equal(getExtensionUpdateSkipReason("win32", env), INTERCOM_REASON);
	assert.equal(getExtensionUpdateSkipReason("linux", env), undefined);
	assert.deepEqual(Object.entries(env).sort(), before);
	assert.deepEqual(
		Object.keys(env).sort(),
		[INTERCOM_SESSION_ID_ENV, "PI_OFFLINE"].sort(),
		"the frozen environment gains no keys",
	);
});
