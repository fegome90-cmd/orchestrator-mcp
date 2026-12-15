import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

function isolatedGitEnv(homeDir: string): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		SystemRoot: process.env.SystemRoot,
		HOME: homeDir,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(homeDir, "empty-git-config"),
	};
}
function assertMinGitVersion() {
	const raw = execFileSync("git", ["--version"], {
		encoding: "utf8",
		env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
	}).trim();
	const match = /^git version (\d+)\.(\d+)/.exec(raw);
	const major = Number(match?.[1] ?? 0);
	const minor = Number(match?.[2] ?? 0);
	if (major < 2 || (major === 2 && minor < 45)) {
		throw new Error(
			`Git >= 2.45.0 is required for --no-lazy-fetch in review tests (found: ${raw})`,
		);
	}
}
before(() => assertMinGitVersion());

const original = ["audit", "correct", "delegate", "plan"];
const enabled = [...original, "review_finalize", "review_prepare"];
async function connect(root?: string) {
	const client = new Client({ name: "pilot", version: "1" });
	await client.connect(
		new StdioClientTransport({
			command: process.execPath,
			args: [fileURLToPath(new URL("../src/server.js", import.meta.url))],
			env: root === undefined ? {} : { ORCHESTRATOR_REVIEW_REPO: root },
		}),
	);
	return client;
}
async function call(
	client: Client,
	name: string,
	args: Record<string, unknown>,
	error = false,
) {
	const r = await client.callTool({ name, arguments: args });
	assert.equal(r.isError === true, error, JSON.stringify(r));
	const block = r.content[0];
	assert.ok(block?.type === "text");
	return JSON.parse(block.text);
}
const input = {
	workId: "stdio",
	objective: "Reduce redundancy",
	invariants: ["Preserve behavior"],
	rules: [],
	testRefs: [],
	baseSha: "0".repeat(40),
	headSha: "1".repeat(40),
};

test("T1: opt-in, schema errors and invalid checkout retain original tools", async () => {
	for (const root of [undefined, "", "relative"]) {
		const client = await connect(root);
		try {
			assert.deepEqual(
				(await client.listTools()).tools.map((t) => t.name).sort(),
				root ? enabled : original,
			);
			const instructions = client.getInstructions() ?? "";
			if (root) {
				assert.match(instructions, /review_prepare/);
				assert.match(instructions, /host-enforced sandbox/i);
			} else {
				assert.match(instructions, /No mandatory pipeline\./);
				assert.doesNotMatch(instructions, /review_prepare/);
			}
			if (root) {
				assert.deepEqual(await call(client, "review_prepare", input, true), {
					status: "ERROR",
					reason: "REPO_INVALIDO",
				});
				const invalid = await client.callTool({
					name: "review_prepare",
					arguments: { ...input, repo: "." },
				});
				assert.equal(invalid.isError, true);
				const plan = await call(client, "plan", {
					workId: "w",
					objective: "test",
					tasks: [
						{
							id: "t",
							goal: "test",
							acceptance: [{ id: "check", check: "ok" }],
						},
					],
				});
				assert.equal(plan.valid, true);
			}
		} finally {
			await client.close();
		}
	}
});
test("tools/list explains how to prepare and close a review", async () => {
	const client = await connect("relative");
	try {
		const catalog = (await client.listTools()).tools;
		const delegateTool = catalog.find((entry) => entry.name === "delegate");
		assert.match(delegateTool?.description ?? "", /optional for packaging/i);
		for (const [name, statuses, fields] of [
			[
				"review_prepare",
				/LISTO.*SIN_DIFF.*FUERA_DE_ALCANCE/,
				[
					["workId", /host/i],
					["baseSha", /40.*hex.*locally.*ancestor/i],
					["headSha", /40.*hex.*locally/i],
					["objective", /simplifier/i],
					["invariants", /preserve/i],
					["rules", /empty/i],
					["testRefs", /empty/i],
				],
			],
			[
				"review_finalize",
				/INCOMPLETO.*OBSOLETO.*FUERA_DE_ALCANCE.*CON_PROPUESTAS.*SIN_PROPUESTAS/,
				[
					["manifest", /review_prepare/],
					["binding", /review_prepare/],
					["expectedRunId", /64.*provider/i],
					[
						"observation",
						/not authenticated.*host.*null|host.*not authenticated.*null/i,
					],
					[
						"observation.anyOf.0.properties.artifactRevision",
						/manifest.*not.*diffSha256/i,
					],
					["receipt", /simplifier.*null/i],
				],
			],
		] as const) {
			const tool = catalog.find((entry) => entry.name === name);
			assert.ok(tool);
			assert.match(tool.description ?? "", statuses);
			assert.match(tool.description ?? "", /content\[0\]\.text/);
			if (name === "review_finalize") {
				assert.match(tool.description ?? "", /not authenticated/i);
			}
			for (const [key, schema] of Object.entries(
				tool.inputSchema.properties ?? {},
			)) {
				assert.ok(
					typeof schema === "object" &&
						schema !== null &&
						"description" in schema &&
						typeof schema.description === "string" &&
						schema.description.trim().length > 0,
					`${name}.${key} missing description`,
				);
			}
			for (const [path, expected] of fields) {
				const description: unknown = path
					.split(".")
					.reduce<unknown>(
						(value, key) =>
							typeof value === "object" && value !== null && key in value
								? Reflect.get(value, key)
								: undefined,
						tool.inputSchema.properties,
					);
				const label = `${name}.${path}`;
				assert.ok(
					typeof description === "object" &&
						description !== null &&
						"description" in description &&
						typeof description.description === "string",
					label,
				);
				assert.match(description.description, expected, label);
			}
		}
	} finally {
		await client.close();
	}
});

test("T1/T7: restart same stdio binary after moving HEAD, no re-diff", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "review-stdio-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = isolatedGitEnv(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();
	git("init", "-q", "--template=", "--object-format=sha1");
	mkdirSync(join(dir, ".git", "info"), { recursive: true });
	function commit(value: string) {
		writeFileSync(join(dir, "score.ts"), value);
		git("add", "score.ts");
		git(
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.invalid",
			"commit",
			"-qm",
			"test",
		);
		return git("rev-parse", "HEAD");
	}
	const args = {
		...input,
		baseSha: commit("  return 0;\n"),
		headSha: commit("  return 1;\n"),
	};
	const client = await connect(dir);
	const packet = await (async () => {
		try {
			assert.deepEqual(
				(await client.listTools()).tools.map((t) => t.name).sort(),
				enabled,
			);
			const { status, manifest, binding } = await call(
				client,
				"review_prepare",
				args,
			);
			assert.equal(status, "LISTO");
			const runId = "fixture";
			const taskAnchor = binding.expectedTaskAnchor;
			const observation = {
				runId,
				taskAnchor,
				outcome: "FINISHED",
				scopeStatus: "pass",
				reference: "fixture",
				artifactRevision: createHash("sha256")
					.update(JSON.stringify(manifest))
					.digest("hex"),
			};
			const receipt = {
				runId,
				taskAnchor,
				diffSha256: manifest.diffSha256,
				role: "simplifier",
				roleVersion: 1,
				reviewedPaths: ["score.ts"],
				findings: [
					{
						path: "score.ts",
						side: "HEAD",
						line: 1,
						quote: "  return 1;",
						maintenanceCost: "fixture",
						proposal: "fixture",
						preserve: "fixture",
						verification: "fixture",
					},
				],
			};
			const request = {
				manifest,
				binding,
				expectedRunId: runId,
				observation,
				receipt,
			};
			const result = await call(client, "review_finalize", request);
			assert.equal(result.status, "CON_PROPUESTAS");
			return { request, result };
		} finally {
			await client.close();
		}
	})();
	commit("  return 2;\n");
	// Re-preparation would now be rejected by the local attributes policy.
	writeFileSync(join(dir, ".git/info/attributes"), "score.ts -diff\n");
	const restarted = await connect(dir);
	try {
		assert.deepEqual(
			await call(restarted, "review_finalize", packet.request),
			packet.result,
		);
	} finally {
		await restarted.close();
	}
});
