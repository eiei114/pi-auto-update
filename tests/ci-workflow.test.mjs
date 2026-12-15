import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const repoRoot = new URL("..", import.meta.url);

// Windows checkouts and CI runners use CRLF, so read the workflow as LF text:
// the indentation-based parsing below must not depend on the line endings.
function readRepoFile(name) {
	return readFileSync(new URL(name, repoRoot), "utf8")
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n");
}

// The block of one job, found by its two-space key under `jobs:` on the top
// level, so a same-named key elsewhere in the file cannot satisfy the test.
function jobBlock(workflow, jobName) {
	const lines = workflow.split("\n");
	const jobsAt = lines.findIndex((line) => /^jobs:$/.test(line));
	assert.ok(jobsAt >= 0, "the CI workflow must keep a top-level jobs section");
	const start = lines.findIndex((line, index) => index > jobsAt && new RegExp(`^ {2}${jobName}:$`).test(line));
	assert.ok(start >= 0, `the CI workflow must keep a ${jobName} job`);
	const block = [];
	for (let index = start + 1; index < lines.length; index += 1) {
		const line = lines[index];
		if (line.trim() === "") {
			block.push(line);
			continue;
		}
		if (line.match(/^ */)[0].length <= 2) break;
		block.push(line);
	}
	return block;
}

// The job's permissions map, and the workflow default that would apply to a
// job declaring none: a workflow-level map widens what the job effectively has.
function permissionScopes(workflow, jobName) {
	const scopes = { job: null, workflow: null };
	const workflowMap = workflow.match(/^permissions:\n((?: {2}[^\s#].*\n?)+)/m);
	if (workflowMap) {
		scopes.workflow = workflowMap[1]
			.split("\n")
			.filter(Boolean)
			.map((line) => line.trim());
	}
	const jobMap = jobBlock(workflow, jobName).join("\n").match(/^ {4}permissions:\n((?: {6}[^\s#].*\n?)+)/m);
	if (jobMap) {
		scopes.job = jobMap[1]
			.split("\n")
			.filter(Boolean)
			.map((line) => line.trim());
	}
	return scopes;
}

function timeoutMinutes(workflow, jobName) {
	const match = jobBlock(workflow, jobName).join("\n").match(/^ {4}timeout-minutes: (\d+)$/m);
	return match ? Number(match[1]) : undefined;
}

// Every assertion this file makes about the `test` job, against any text, so the
// negative fixtures below prove the assertions reject a widened or unbounded job.
function checkTestJob(workflow) {
	const scopes = permissionScopes(workflow, "test");
	assert.deepEqual(scopes.job, ["contents: read"], "the test job must request contents: read and nothing else");
	assert.equal(scopes.workflow, null, "the CI workflow must not declare a wider default permission map");
	assert.doesNotMatch(workflow, /^\s+\w[\w-]*:\s*write\b/m, "no scope in the CI workflow may request write access");

	const minutes = timeoutMinutes(workflow, "test");
	assert.ok(minutes !== undefined, "the test job must declare a bounded timeout-minutes");
	assert.ok(Number.isInteger(minutes) && minutes > 0 && minutes <= 30, `timeout-minutes must be a bounded positive integer, got ${minutes}`);
}

const workflow = readRepoFile(".github/workflows/ci.yml");
const job = checkTestJob(workflow);

test("CI test job requests contents: read and nothing wider", () => {
	const scopes = permissionScopes(workflow, "test");
	assert.deepEqual(scopes.job, ["contents: read"]);
	assert.equal(scopes.workflow, null);
	assert.doesNotMatch(workflow, /^\s+\w[\w-]*:\s*write\b/m);
});

test("CI test job has a bounded timeout-minutes", () => {
	const minutes = timeoutMinutes(workflow, "test");
	assert.equal(typeof minutes, "number", "the test job must declare timeout-minutes");
	assert.ok(Number.isInteger(minutes) && minutes > 0 && minutes <= 30, `timeout-minutes must be a bounded positive integer, got ${minutes}`);
});

test("CI matrix, action pins, Node version, npm cache and ci step stay unchanged", () => {
	const block = jobBlock(workflow, "test").join("\n");
	assert.match(block, /^ {4}strategy:\n {6}fail-fast: false$/m);
	assert.match(block, /^ {8}os: \[ubuntu-latest, windows-latest\]$/m);
	assert.match(block, /^ {4}runs-on: \$\{\{ matrix\.os \}\}$/m);
	assert.match(block, /^ {6}- uses: actions\/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7$/m);
	assert.match(block, /^ {6}- uses: actions\/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7$/m);
	assert.match(block, /^ {10}node-version: 24\.15\.0$/m);
	assert.match(block, /^ {10}cache: npm$/m);
	assert.match(block, /^ {6}- run: npm ci$/m);
	assert.match(block, /^ {6}- run: npm run ci$/m);
});

test("the CI job assertions reject a widened, unscoped or unbounded job", () => {
	const fixture = (from, to) => {
		const text = workflow.replace(from, to);
		assert.notEqual(text, workflow, `the fixture ${JSON.stringify(from)} must change the workflow`);
		return text;
	};

	assert.throws(() => checkTestJob(fixture("    permissions:\n      contents: read\n", "    permissions:\n      contents: write\n")), /contents: read/);
	assert.throws(() => checkTestJob(fixture("    permissions:\n      contents: read\n", "")), /contents: read/);
	assert.throws(() => checkTestJob(fixture("jobs:\n", "permissions:\n  contents: read\njobs:\n")), /wider default permission map/);
	assert.throws(() => checkTestJob(fixture(/^ {4}timeout-minutes: \d+$/m, "")), /bounded timeout-minutes/);
	assert.throws(() => checkTestJob(fixture(/^ {4}timeout-minutes: \d+$/m, "    timeout-minutes: 0")), /bounded positive integer/);

	// The real workflow passes the same battery, so the fixtures above are not
	// rejecting a shape the assertions never accept.
	assert.doesNotThrow(() => checkTestJob(workflow));
	assert.ok(job === undefined, "checkTestJob returns nothing; it only asserts");
});
