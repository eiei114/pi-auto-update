import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const repoRoot = new URL("..", import.meta.url);

// Windows checkouts and CI runners use CRLF, so read both files as LF text:
// a sentence wrapped over two lines must not depend on the checkout's line endings.
function readRepoFile(name) {
	return readFileSync(new URL(name, repoRoot), "utf8")
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n");
}

const readme = readRepoFile("README.md");
const packageJson = JSON.parse(readRepoFile("package.json"));

const publishedCountWords = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

// The `## Package contents` section body.
function readContentsSection() {
	const section = readme.split(/^## Package contents$/m)[1]?.split(/^## /m)[0];
	assert.ok(section, "README must keep a Package contents section");
	return section;
}

function readPackageJsonFiles() {
	const files = packageJson.files;
	assert.ok(Array.isArray(files) && files.length > 0, "package.json must declare a non-empty files array");
	for (const entry of files) {
		assert.equal(typeof entry, "string", `package.json files entry ${entry} must be a string`);
		assert.ok(entry.length > 0, "package.json files entries must not be empty");
	}
	return files;
}

// A files entry covers a table path when the two are equal, or when the entry is a
// directory (`docs/`) and the path lives inside it (`docs/release.md`).
function isPublishedPath(path, files) {
	return files.some((entry) => {
		if (!entry.endsWith("/")) {
			return path === entry;
		}
		const directory = entry.slice(0, -1);
		return path === directory || path.startsWith(`${directory}/`);
	});
}

// The `## Package contents` table rows, as the backticked path in the first cell.
function readContentsRows(section) {
	return section
		.split("\n")
		.filter((line) => line.startsWith("|"))
		.map((line) => line.split("|")[1]?.trim() ?? "")
		.filter((cell) => cell.startsWith("`"))
		.map((cell) => cell.replace(/^`([^`]+)`.*$/, "$1"));
}

// The section prose, with the table rows removed.
function readContentsProse(section) {
	return section
		.split("\n")
		.filter((line) => !line.startsWith("|"))
		.join(" ");
}

// The repository-only paths the section prose names as excluded by `files`.
function readRepositoryOnlyPaths(section) {
	const prose = readContentsProse(section);
	assert.match(
		prose,
		/stay in the repository and are excluded by `files` in `package\.json`/,
		"README Package contents must keep the sentence naming the repository-only paths excluded by package.json files",
	);
	const repositoryOnly = [...prose.matchAll(/`([^`]+\/)` and `([^`]+\/)` stay in the repository/g)].flatMap((match) => [
		match[1],
		match[2],
	]);
	assert.ok(
		repositoryOnly.length > 0,
		"README Package contents must name the repository-only paths in the sentence that excludes them by package.json files",
	);
	return repositoryOnly;
}

test("README install pin example matches the package.json version", () => {
	const pins = [...readme.matchAll(/pi install npm:pi-auto-update@([0-9A-Za-z.-]+)/g)].map((match) => match[1]);
	assert.ok(pins.length > 0, "README must keep a pinned install example");
	for (const pin of pins) {
		assert.equal(pin, packageJson.version, `README pins ${pin} but package.json is ${packageJson.version}`);
	}
});

test("README supported Node floor matches package.json engines.node", () => {
	const floor = readme.match(/Node (\d+\.\d+\.\d+) is the supported floor/)?.[1];
	assert.ok(floor, "README must keep the supported Node floor sentence");
	const enginesNode = packageJson.engines?.node;
	assert.equal(typeof enginesNode, "string", "package.json must declare engines.node");
	const enginesFloor = enginesNode.match(/^>=\s*(\d+\.\d+\.\d+)$/)?.[1];
	assert.ok(enginesFloor, `package.json engines.node ${enginesNode} must be a >= floor`);
	assert.equal(
		enginesFloor,
		floor,
		`package.json declares engines.node ${enginesNode} but README states the ${floor} floor`,
	);
});

test("README release section describes the manual owner-run Auto Release flow", () => {
	const releaseSection = readme.split(/^## Release$/m)[1]?.split(/^## /m)[0];
	assert.ok(releaseSection, "README must keep a Release section");
	assert.match(releaseSection, /run \*\*Auto Release\*\* manually on the `main` branch/);
	assert.match(releaseSection, /does not publish anything|does not start a release/);
	assert.doesNotMatch(releaseSection, /npm version (patch|minor|major)/);
	assert.doesNotMatch(releaseSection, /^```\n?git push$/m);
});

test("README release section names the install pin as part of the version bump", () => {
	const releaseSection = readme.split(/^## Release$/m)[1]?.split(/^## /m)[0];
	assert.ok(releaseSection, "README must keep a Release section");
	assert.match(releaseSection, /README\.md` install pin example/);
	assert.match(releaseSection, /pi install npm:pi-auto-update@<version>/);
});

test("README package contents lists the repository scripts and tests", () => {
	const contentsSection = readContentsSection();
	assert.match(contentsSection, /\| `scripts\/` \|/);
	assert.match(contentsSection, /\| `tests\/` \|/);
});

test("README package contents lists every package.json files entry", () => {
	const rows = readContentsRows(readContentsSection());
	assert.ok(rows.length > 0, "README Package contents must keep a table of backticked paths");
	for (const entry of readPackageJsonFiles()) {
		assert.ok(
			rows.some((path) => isPublishedPath(path, [entry])),
			`package.json files entry ${entry} has no README Package contents row`,
		);
	}
});

test("README package contents rows are files entries or documented repository-only paths", () => {
	const contentsSection = readContentsSection();
	const files = readPackageJsonFiles();
	const repositoryOnly = readRepositoryOnlyPaths(contentsSection);
	for (const path of readContentsRows(contentsSection)) {
		assert.ok(
			isPublishedPath(path, files) || repositoryOnly.includes(path),
			`README Package contents row ${path} is neither a package.json files entry nor a documented repository-only path`,
		);
	}
	for (const path of repositoryOnly) {
		assert.ok(
			!isPublishedPath(path, files),
			`README documents ${path} as repository-only but package.json files publishes it`,
		);
	}
});

test("README package contents states which entries are published", () => {
	const contentsSection = readContentsSection();
	const files = readPackageJsonFiles();
	const publishedCount = readContentsRows(contentsSection).filter((path) => isPublishedPath(path, files)).length;
	assert.ok(publishedCount > 0, "README Package contents must list at least one published path");
	const publishedWord = readContentsProse(contentsSection).match(
		/Only the first ([a-z]+) paths above are published in the npm tarball/,
	)?.[1];
	assert.ok(
		publishedWord,
		"README Package contents must state which paths are published in the npm tarball",
	);
	assert.equal(
		publishedCountWords.indexOf(publishedWord),
		publishedCount,
		`README Package contents says the first ${publishedWord} paths are published but ${publishedCount} published rows are listed above`,
	);
});
