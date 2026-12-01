// node --test flap/test
// Checks the Covenant Mini App (flap/mini-app) against the contracts, the deployment record and its packages. No
// dependencies beyond Node and unzip.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MANIFESTS, PAIRS, deploymentBlock, kinds, readDeployment, readSignatures, renderComponent, taxTokenImpl } from "../scripts/sync-mini-app.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const flap = (...p) => path.join(root, "flap", ...p);
const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const abi = (name) => { const raw = readJson(path.join(root, "contracts/abi", `${name}.json`)); return Array.isArray(raw) ? raw : raw.abi; };

const deployment = readDeployment(path.join(root, "contracts/deployments/97.json"));
const sig = readSignatures();
const component = fs.readFileSync(flap("mini-app/Component.tsx"), "utf8");
const i18n = readJson(flap("mini-app/i18n.json"));

// Getters the factory has in its Solidity source but not yet in the exported ABI (contracts/abi is re-exported by
// scripts/dev-abi.sh after a contract change). Each is checked against the source instead.
const PENDING_IN_ABI = { CovenantLauncherFactory: { commissionReceiver: /address public immutable commissionReceiver;/ } };
const SOURCES = { CovenantLauncherFactory: "contracts/src/launcher/CovenantLauncherFactory.sol" };

/** Split a parameter list at its top-level commas. */
function splitTop(text) {
  const out = []; let depth = 0; let cur = "";
  for (const ch of text) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** The canonical type of one human-readable parameter ("(uint256 a, bool b)[] name" -> "(uint256,bool)[]"). */
function paramType(p) {
  if (p.startsWith("(")) {
    let depth = 0; let end = 0;
    for (let i = 0; i < p.length; i++) { if (p[i] === "(") depth++; if (p[i] === ")") { depth--; if (depth === 0) { end = i; break; } } }
    const suffix = /^((?:\[\d*\])*)/.exec(p.slice(end + 1))[1];
    return `(${splitTop(p.slice(1, end)).map(paramType).join(",")})${suffix}`;
  }
  return p.split(/\s+/)[0];
}

/** Parse "function name(params) mutability returns (params)" into canonical parts. */
function parseSignature(s) {
  const m = /^function (\w+)\((.*)$/.exec(s);
  assert.ok(m, `not a function signature: ${s}`);
  let depth = 1; let i = 0; const rest = m[2];
  for (; i < rest.length; i++) { if (rest[i] === "(") depth++; if (rest[i] === ")") { depth--; if (depth === 0) break; } }
  const inputs = splitTop(rest.slice(0, i)).map(paramType);
  const tail = rest.slice(i + 1).trim();
  const mutability = /^(view|pure|payable)\b/.exec(tail)?.[1] ?? "nonpayable";
  const ret = /returns \((.*)\)$/.exec(tail);
  const outputs = ret ? splitTop(ret[1]).map(paramType) : [];
  return { name: m[1], inputs, outputs, mutability };
}

/** Canonical type of an ABI JSON parameter. */
function abiType(p) {
  if (p.type.startsWith("tuple")) return `(${p.components.map(abiType).join(",")})${p.type.slice(5)}`;
  return p.type;
}

function checkAgainst(contract, signature) {
  const s = parseSignature(signature);
  const found = abi(contract).filter((e) => e.type === "function" && e.name === s.name);
  if (!found.length && PENDING_IN_ABI[contract]?.[s.name]) {
    const source = fs.readFileSync(path.join(root, SOURCES[contract]), "utf8");
    assert.match(source, PENDING_IN_ABI[contract][s.name], `${contract}.${s.name} not in the ABI nor the source`);
    return;
  }
  const f = found.find((e) => JSON.stringify(e.inputs.map(abiType)) === JSON.stringify(s.inputs));
  assert.ok(f, `${contract}.${s.name}(${s.inputs}) is not in contracts/abi/${contract}.json`);
  assert.deepEqual(s.outputs, f.outputs.map(abiType), `${contract}.${s.name}: return types`);
  assert.equal(s.mutability, f.stateMutability, `${contract}.${s.name}: mutability`);
}

test("every reviewed signature is a function of the contract it is declared on", () => {
  const contracts = {
    portal: "IPortal", lens: "CovenantLens", launcherFactory: "CovenantLauncherFactory", launcher: "CovenantLauncher",
    vaultFactory: "CovenantVaultFactory", vault: "CovenantVault", identity: "IERC8004Identity",
  };
  for (const [role, contract] of Object.entries(contracts)) {
    for (const s of [...(sig[role].allow ?? []), ...(sig[role].read ?? [])]) checkAgainst(contract, s);
  }
  checkAgainst("CovenantLauncherFactory", sig.launcher.resolver);
  checkAgainst("CovenantVaultFactory", sig.vault.resolver);
  // Flap's tax token implementation is not in contracts/abi: one ERC-20 view, read before mining a salt.
  assert.deepEqual(sig.taxToken.read, ["function totalSupply() view returns (uint256)"]);
});

test("writes are only the user actions, and the gas-hungry finalize is sent with Flap's 15M cap", () => {
  const writes = Object.values(sig).flatMap((r) => r.allow ?? []).map((s) => parseSignature(s).name).sort();
  assert.deepEqual(writes, ["claimRefund", "claimTokens", "contribute", "declareAbandoned", "finalize", "newLauncher"]);
  assert.match(component, /const FINALIZE_GAS = 15_000_000n;/);
  assert.match(component, /launcherWrite\("finalize", \{ gas: FINALIZE_GAS \}\)/);
  const launcher = fs.readFileSync(path.join(root, "contracts/src/launcher/CovenantLauncher.sol"), "utf8");
  assert.match(launcher, /uint256 public constant FINALIZE_GAS_LIMIT = 15_000_000;/);
});

test("manifests and the component's deployment block come from the deployment record", () => {
  execFileSync(process.execPath, [flap("scripts/sync-mini-app.mjs"), "--check"], { stdio: "pipe" });
  for (const kind of kinds(deployment)) {
    const m = readJson(MANIFESTS[kind]);
    assert.equal(m.schemaVersion, 2);
    assert.equal(m.mode, "mini-app");
    assert.equal(m.appModel, "standalone");
    assert.deepEqual(m.match, { bindings: [] });
    assert.deepEqual(m.walletChains, [deployment.chainId]);
    assert.match(m.artifactId, new RegExp(`^vaultui_${m.slug}_[0-9A-Z]{26}$`));
    assert.match(m.displayTitle.en, /Covenant/);
    const byId = Object.fromEntries(m.walletContracts.map((c) => [c.id, c]));
    assert.equal(byId["flap-portal"].address, deployment.portal);
    assert.equal(byId["covenant-lens"].address, deployment.lens);
    assert.equal(byId["launcher-factory"].address, deployment[PAIRS[kind].launcherFactory]);
    assert.equal(byId["vault-factory"].address, deployment[PAIRS[kind].vaultFactory]);
    assert.equal(byId["flap-tax-token"].address, taxTokenImpl());
    assert.equal(byId["erc8004-identity"].address, deployment.identityRegistry);
    assert.deepEqual(byId["launcher-factory"].resolvedContracts.map((r) => r.id), ["launcher"]);
    assert.deepEqual(byId["vault-factory"].resolvedContracts.map((r) => r.id), ["vault"]);
    for (const c of m.walletContracts) assert.equal(c.chainId, deployment.chainId);
    // The rendered component names exactly the manifest's addresses.
    const rendered = renderComponent(component, deployment, kind);
    for (const c of m.walletContracts) assert.ok(rendered.includes(`"${c.address}"`), `${kind}: ${c.id} address missing from Component.tsx`);
  }
  assert.ok(component.includes(deploymentBlock(deployment, "production")), "Component.tsx carries the production pair");
  assert.equal(readJson(MANIFESTS.production).slug, "covenant");
  assert.equal(readJson(MANIFESTS.demo).slug, "covenant-demo");
});

test("no external links, URLs or redirects in the Mini App", () => {
  for (const file of ["Component.tsx", "VaultABI.ts", "i18n.json"]) {
    const text = fs.readFileSync(flap("mini-app", file), "utf8");
    assert.doesNotMatch(text, /https?:\/\//, `${file} contains a URL`);
    assert.doesNotMatch(text, /\b(?:ExternalLink|AddressLink|openExplorerTx|window\.open|location\.)/, `${file} links out`);
  }
});

test("translations: same keys and placeholders in en, zh and ko; every key the component uses exists", () => {
  const en = Object.keys(i18n.en).sort();
  assert.deepEqual(Object.keys(i18n).sort(), ["en", "ko", "zh"]);
  for (const locale of ["zh", "ko"]) {
    assert.deepEqual(Object.keys(i18n[locale]).sort(), en, `${locale} keys`);
    for (const k of en) {
      const ph = (v) => (v.match(/\{\w+\}/g) ?? []).sort().join();
      assert.equal(ph(i18n[locale][k]), ph(i18n.en[k]), `${locale}.${k} placeholders`);
    }
  }
  for (const locale of Object.keys(i18n)) for (const [k, v] of Object.entries(i18n[locale])) assert.ok(v.trim(), `${locale}.${k} is empty`);
  const used = new Set([...component.matchAll(/\bt\("([\w.]+)"/g)].map((m) => m[1]));
  const keyLike = new Set([...component.matchAll(/"((?:app|tabs|wallet|commission|explore|state|agent|labels|raise|position|positions|abandon|contracts|guardian|vault|terms|messages|actions|detail|errors|form|how|rules|units)\.[\w.]+)"/g)].map((m) => m[1]));
  for (const key of [...used, ...keyLike]) assert.ok(en.includes(key), `missing message ${key}`);
  for (const key of en) assert.ok(used.has(key) || keyLike.has(key), `unused message ${key}`);
});

test("the commission is disclosed on the launch form, How it works and every screen", () => {
  for (const locale of Object.keys(i18n)) for (const key of ["commission.short", "commission.strip", "commission.body"]) assert.match(i18n[locale][key], /6%/, `${locale}.${key}`);
  assert.match(component, /<CommissionStrip ctx=\{ctx\} \/>/, "the strip sits in the header of every tab");
  assert.ok((component.match(/<CommissionPanel ctx=\{ctx\} \/>/g) ?? []).length >= 3, "launch step 1, review and How it works");
});

test("committed packages match their SHA-256 and the rendered sources", (t) => {
  const sums = flap("packages/covenant-mini-app.sha256");
  if (!fs.existsSync(sums)) { t.skip("no Mini App packages yet: run flap/scripts/package-mini-app.sh"); return; }
  const lines = fs.readFileSync(sums, "utf8").trim().split("\n").map((l) => l.split(/\s+/));
  assert.deepEqual(lines.map(([, f]) => f).sort(), kinds(deployment).map((k) => (k === "demo" ? "covenant-mini-app-demo.zip" : "covenant-mini-app.zip")).sort());
  for (const [sha, file] of lines) {
    const zip = flap("packages", file);
    assert.equal(crypto.createHash("sha256").update(fs.readFileSync(zip)).digest("hex"), sha, file);
    const kind = file.includes("-demo") ? "demo" : "production";
    const folder = readJson(MANIFESTS[kind]).slug;
    const entry = (name) => execFileSync("unzip", ["-p", zip, `src/vaults/${folder}/${name}`]);
    assert.equal(entry("Component.tsx").toString(), renderComponent(component, deployment, kind), `${file} Component.tsx is stale`);
    for (const f of ["VaultABI.ts", "i18n.json"]) assert.ok(entry(f).equals(fs.readFileSync(flap("mini-app", f))), `${file} ${f} is stale`);
    assert.ok(entry("manifest.json").equals(fs.readFileSync(MANIFESTS[kind])), `${file} manifest.json is stale`);
  }
});
