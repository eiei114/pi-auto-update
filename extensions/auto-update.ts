import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const STATUS_KEY = "pi-auto-update";
const UPDATE_TIMEOUT_MS = 15 * 60 * 1000;
const INTERCOM_SESSION_ID_ENV = "PI_INTERCOM_SESSION_ID";

type UpdateStep = {
	label: string;
	args: string[];
	windowsLockNotice: string;
};

type CommandInvocation = {
	command: string;
	args: string[];
};

const UPDATE_STEPS: UpdateStep[] = [
	{
		label: "extensions",
		args: ["update", "--extensions"],
		windowsLockNotice:
			"extensions: deferred — Windows package files are in use; close all Pi runtimes and run pi update --extensions from a shell",
	},
	{
		label: "Pi",
		args: ["update"],
		windowsLockNotice:
			"Pi: deferred — Windows Pi files are in use; close all Pi runtimes and run pi update from a shell",
	},
];

const WINDOWS_PACKAGE_LOCK_PATTERNS = [
	/\bEBUSY\b/i,
	/\b4294963214\b/,
	// libuv reports the lock errno as its own token (`errno -4082`, `code: -4082`),
	// so keep it anchored away from alphanumeric or path text such as `dev-4082\`
	// that an unrelated failure can print.
	/(?:^|[^\w\\/])-4082\b/,
];

/**
 * npm and pnpm install Windows CLI entrypoints as .cmd shims. Pi's exec API
 * deliberately uses shell:false, so resolve those shims through cmd.exe.
 */
export function getPiCommandInvocation(
	args: string[],
	platform: NodeJS.Platform = process.platform,
	comSpec: string | undefined = process.env.ComSpec ?? process.env.COMSPEC,
): CommandInvocation {
	if (platform !== "win32") return { command: "pi", args };

	return {
		command: comSpec || "cmd.exe",
		args: ["/d", "/s", "/c", ["pi", ...args].join(" ")],
	};
}

function isTruthy(value: string | undefined): boolean {
	return /^(1|true|yes)$/i.test(value ?? "");
}

function isFalsey(value: string | undefined): boolean {
	return /^(0|false|no)$/i.test(value ?? "");
}

function shouldSkipAutoUpdate(): string | undefined {
	if (isTruthy(process.env.PI_OFFLINE)) return "offline mode";
	if (isFalsey(process.env.PI_AUTO_UPDATE)) return "PI_AUTO_UPDATE is disabled";
	return undefined;
}

export function getExtensionUpdateSkipReason(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
): string | undefined {
	if (platform !== "win32") return undefined;
	if (env[INTERCOM_SESSION_ID_ENV]?.trim()) {
		return "an active pi-intercom runtime may keep extension package files locked";
	}
	return undefined;
}

export function isWindowsPackageLockFailure(
	output: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	return isWindowsPackageLockFailureStreams(output, "", platform);
}

function isWindowsPackageLockFailureStreams(
	stdout: string,
	stderr: string,
	platform: NodeJS.Platform = process.platform,
): boolean {
	if (platform !== "win32") return false;
	// npm lock failures usually land on stderr; scan it before verbose stdout.
	const sources = stderr ? [stderr, stdout] : [stdout];
	for (const text of sources) {
		if (WINDOWS_PACKAGE_LOCK_PATTERNS.some((pattern) => pattern.test(text))) return true;
	}
	return false;
}

function truncateDiagnostic(text: string): string {
	const limit = 300;
	if (text.length <= limit) return text;
	// A supplementary code point starting at the last allowed code unit would be split.
	const boundaryCodePoint = text.codePointAt(limit - 1)!;
	return text.slice(0, boundaryCodePoint > 0xffff ? limit - 1 : limit);
}

function lastOutputLine(stdout: string, stderr: string): string | undefined {
	const combined = stderr.length > 0 ? `${stdout}\n${stderr}` : stdout;
	let end = combined.length;
	while (end > 0) {
		let start = end;
		while (start > 0 && combined[start - 1] !== "\n") start -= 1;
		const line = combined.slice(start, end).replace(/\r$/, "").trim();
		if (line) return truncateDiagnostic(line);
		end = start;
		while (end > 0 && combined[end - 1] === "\n") end -= 1;
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	let inFlight: Promise<void> | undefined;

	async function runUpdates(ctx: ExtensionContext): Promise<void> {
		if (inFlight) {
			// Joining silently reads as a broken command; the run's own completion
			// or failure notification still stands, and a rejection propagates.
			if (ctx.hasUI) {
				ctx.ui.notify("Pi auto-update is already running; this request joined it.", "info");
			}
			return inFlight;
		}

	inFlight = (async () => {
			const failures: string[] = [];
			const successes: string[] = [];
			const notices: string[] = [];
			const extensionSkipReason = getExtensionUpdateSkipReason();
			const steps = extensionSkipReason
				? UPDATE_STEPS.filter((step) => step.label !== "extensions")
				: UPDATE_STEPS;

			if (extensionSkipReason) {
				notices.push(
					`extensions: skipped — ${extensionSkipReason}; close all Pi runtimes and run pi update --extensions from a shell`,
				);
			}

			try {
				for (const step of steps) {
					ctx.ui.setStatus(STATUS_KEY, `Updating ${step.label}...`);

					try {
						const invocation = getPiCommandInvocation(step.args);
						const result = await pi.exec(invocation.command, invocation.args, {
							cwd: ctx.cwd,
							timeout: UPDATE_TIMEOUT_MS,
						});

						if (result.killed) {
							// No signal or maxBuffer is passed here, so the timeout is what
							// kills the step; a bare "terminated" reads like the user closed Pi.
							failures.push(
								`${step.label}: terminated after ${UPDATE_TIMEOUT_MS / 60_000} minutes; ` +
									`run pi ${step.args.join(" ")} from a shell to see where it stops`,
							);
						} else if (result.code !== 0) {
							const detail = lastOutputLine(result.stdout, result.stderr);
							if (isWindowsPackageLockFailureStreams(result.stdout, result.stderr)) {
								notices.push(step.windowsLockNotice);
							} else {
								failures.push(`${step.label}: exit ${result.code}${detail ? ` — ${detail}` : ""}`);
							}
						} else {
							const line = lastOutputLine(result.stdout, result.stderr);
							if (line) successes.push(`${step.label}: ${line}`);
						}
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						if (isWindowsPackageLockFailure(message)) {
							notices.push(step.windowsLockNotice);
						} else {
							failures.push(`${step.label}: ${truncateDiagnostic(message)}`);
						}
					}
				}
			} finally {
				ctx.ui.setStatus(STATUS_KEY, undefined);
			}

			if (!ctx.hasUI) return;

			if (failures.length > 0) {
				// A partial run still has to show what the successful step reported,
				// so keep the completion branch's order: successes, failures, notices.
				const details = [...successes, ...failures, ...notices].join("\n");
				ctx.ui.notify(`Pi auto-update failed\n${details}`, "warning");
			} else if (successes.length > 0 || notices.length > 0) {
				ctx.ui.notify(`Pi auto-update completed\n${[...successes, ...notices].join("\n")}`, "info");
			} else {
				ctx.ui.notify("Pi extensions and Pi update checks completed", "info");
			}
		})().finally(() => {
			inFlight = undefined;
		});

		return inFlight;
	}

	pi.on("session_start", async (event, ctx) => {
		if (event.reason !== "startup") return;

		const skipReason = shouldSkipAutoUpdate();
		if (skipReason) {
			if (ctx.hasUI) ctx.ui.notify(`Pi auto-update skipped: ${skipReason}`, "info");
			return;
		}

		await runUpdates(ctx);
	});

	pi.registerCommand("auto-update-now", {
		description: "Run pi update --extensions, then pi update",
		handler: async (args, ctx) => {
			// The README documents a bare command, so an argument typed after
			// reading the two-step description must not silently start a full run.
			if (args.trim()) {
				if (ctx.hasUI) {
					ctx.ui.notify(
						"auto-update-now takes no arguments; it runs pi update --extensions then pi update",
						"info",
					);
				}
				return;
			}

			await runUpdates(ctx);
		},
	});
}
