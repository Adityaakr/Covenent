"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bytesToHex, decodeErrorResult, decodeEventLog, encodeAbiParameters, getAddress, hexToBytes, isAddress, keccak256, stringToBytes, toFunctionSelector, type AbiParameter } from "viem";
import { formatTokenAmount, handleTxError, parseTokenAmount, useFlapSdk, type FlapChainSdk, type ResolvedContractHandle } from "@/src/sdk";
import { Alert, Button, Card, CardContent, CardHeader, CardTitle, CopyButton, Countdown, Input, Metric, StatusBadge } from "@/src/ui";
import { ArrowLeft, Bot, BookOpen, Compass, Landmark, Rocket, ShieldCheck, Wallet } from "lucide-react";
import { covenantErrorsAbi, createdEventAbi, identityAbi, launcherAbi, launcherFactoryAbi, lensAbi, portalAbi, taxTokenAbi, vaultAbi, vaultFactoryAbi } from "./VaultABI";

// ─── Types ──────────────────────────────────────────────────────────────────────────────────────────────────────────

type Hex = `0x${string}`;
type Translate = (key: string, fallback?: string, values?: Record<string, string | number>) => string;
type Reader = Pick<FlapChainSdk, "readContract" | "resolveContract">;
type Tab = "explore" | "launch" | "positions" | "rules";

type Tranche = { amount: bigint; multiple: bigint; progress: bigint; window: bigint; unlocked: boolean; targetUsd: bigint };
type Status = {
  launcher: Hex; vault: Hex; token: Hex; pair: Hex; state: number;
  committed: bigint; accepted: bigint; minRaise: bigint; cap: bigint; saleDeadline: bigint; contributorCount: bigint;
  treasury: bigint; owedTeam: bigint; bookValue: bigint; salePriceBnb: bigint; spotBnb: bigint; lastTwapBnb: bigint; premiumBps: bigint;
  redeemableSupply: bigint; lockedTeam: bigint; totalRevenue: bigint; tapPaid: bigint; totalRedeemed: bigint;
  tapUsdPer30d: bigint; tapCapPer30d: bigint; lastBnbUsd: bigint; disclosurePaused: boolean;
  exitStreak: bigint; exitStreakNeeded: bigint; roundEnd: bigint; cooldownEnd: bigint; roundsOpened: bigint;
  lastHeartbeat: bigint; heartbeatDeadline: bigint; abandonable: boolean;
  lastObservedAt: bigint; nextPokeAt: bigint; lastTrusted: boolean; lastStrict: boolean; lastAtlas: boolean; lastDeep: boolean;
  usdSalePrice: bigint; tranches: readonly Tranche[]; teamWallet: Hex; agentId: bigint;
};
type Terms = {
  name: string; symbol: string; meta: string; salt: Hex; totalSupply: bigint; saleBps: number; poolBps: number;
  trancheBps: readonly number[]; trancheMultiple: readonly number[]; minRaise: bigint; cap: bigint; saleDuration: number;
  buyTaxBps: number; sellTaxBps: number; taxDuration: number; teamWallet: Hex; tapUsdPer30d: bigint; tapCapBps: number;
  cliff: number; unlockWindow: number; exitStreak: number; roundLength: number; cooldown: number; exitFeeBps: number;
  heartbeat: number; agentId: bigint; reportRelayer: Hex;
};
type Profile = {
  minSaleDuration: number; maxSaleDuration: number; minExitStreak: number; maxExitStreak: number; minRoundLength: number;
  minCooldown: number; minHeartbeat: number; maxHeartbeat: number; minUnlockWindow: number; maxCliff: number; minPokeGap: number;
  maxStep: number; staleAfter: number; antiFarmerDuration: number; requireGraduation: boolean; launchRetryWindow: number;
};
type Downside = { tokens: bigint; redeemNow: bigint; atBookGross: bigint; atBookNet: bigint; bookValue: bigint; floorBpsOfSale: bigint };
type Issuer = { teamWallet: Hex; agentId: bigint; agentBound: boolean; agentOwner: Hex; agentURI: string; outcomesFromThisVault: bigint; reportsPosted: bigint };
type Covenant = { index: number; status: Status; terms: Terms | null };
/** What the factory says about the platform commission: a receiver, the zero address, or no such getter on this factory. */
type Commission = { kind: "set"; receiver: Hex } | { kind: "zero" } | { kind: "missing" } | { kind: "unknown" };
type FactoryInfo = { profileName: string; profile: Profile | null; commission: Commission; saltFee: bigint | null; paired: boolean | null };
type WriteRequest = Parameters<FlapChainSdk["writeContract"]>[0];

// ─── Deployment ─────────────────────────────────────────────────────────────────────────────────────────────────────
// The one place the Mini App names its chain and contracts. flap/scripts/sync-mini-app.mjs writes this block and the
// manifest's walletContracts from the same deployment record, per package (production or demo pair). Do not edit.
// <deployment>
const CHAIN_ID = 97;
const PORTAL = "0x000042108465206185A077Edc3F3fd2b49060000";
const LENS = "0x21DA47FC79DaF6479A1703aab1E5fc18B5bFa6b4";
const LAUNCHER_FACTORY = "0x528374FeF9da2C31C646E59AE19EB2aE18b7a0DF";
const VAULT_FACTORY = "0xAbb9811f529B793c86848211522B789071671ebC";
const TAX_TOKEN_IMPL = "0x7777c57ff7dc441c1715b2e36fa581c48B782222";
const IDENTITY_REGISTRY = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const PORTAL_MAX_VALUE_WEI = 10000000000000000n;
const CONTRIBUTE_MAX_VALUE_WEI = 100000000000000000000n;
// </deployment>

// ─── Constants ──────────────────────────────────────────────────────────────────────────────────────────────────────

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = /^0x0{40}$/i;
const ZERO_ADDRESS = `0x${"0".repeat(40)}` as Hex;
const RAISING = 0, FAILED = 1, ACTIVE = 2, EXIT_ROUND = 3, COOLDOWN = 4, WIND_DOWN = 5;
const STATE_KEYS = ["state.raising", "state.failed", "state.active", "state.exitRound", "state.cooldown", "state.windDown"];
/** CovenantLauncher.FINALIZE_GAS_LIMIT: finalize needs 12M gas left at its check; Flap's SDK allows 15M on BNB Chain. */
const FINALIZE_GAS = 15_000_000n;
const PAGE = 24;
const DAY = 86_400;
const WAD = 10n ** 18n;
/** EIP-1167 clone init code around the implementation: the Portal deploys the tax token with CREATE2 from it. */
const CLONE_HEAD = "3d602d80600a3d3981f3363d3d373d3d3d363d73";
const CLONE_TAIL = "5af43d82803e903d91602b57fd5bf3";
/** A nonzero placeholder salt for the checkTerms preflight before mining (the factory only refuses zero). */
const CHECK_SALT = `0x${"0".repeat(63)}1` as Hex;
// The bounds CovenantTermsLib enforces on every factory (the profile adds the time bounds).
const B = { minSupply: 1_000_000, maxSupply: 1_000_000_000_000, maxCapBnb: 100_000, maxTranches: 8, maxMultiple: 10_000, maxTax: 1000, minHigherTax: 100,
  minTaxDuration: 30 * DAY, maxTaxDuration: 100 * 365 * DAY, maxTapCap: 1000, maxExitFee: 300, minSale: 4000, minPool: 500, maxTeam: 3000,
  maxRound: 90 * DAY, maxCooldown: 365 * DAY, maxUnlockWindow: 365 * DAY, maxTapUsd: 1_000_000_000, maxName: 64, maxSymbol: 16, maxMeta: 512 };

// ─── Formatting ─────────────────────────────────────────────────────────────────────────────────────────────────────

function bnb(value: bigint | null | undefined, precision = 4) {
  return value === null || value === undefined ? "—" : formatTokenAmount(value, 18, precision);
}

/** A whole-token amount with thousands separators (no Intl). */
function tokens(value: bigint | null | undefined) {
  if (value === null || value === undefined) return "—";
  const whole = (value / WAD).toString();
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** An integer with thousands separators. */
function grouped(n: number) {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function usd(value: bigint | null | undefined) {
  if (value === null || value === undefined) return "—";
  return "$" + tokens(value);
}

/** A per-token BNB value far below 1, as a plain decimal with `digits` significant figures. */
function perToken(value: bigint | null | undefined, digits = 4) {
  if (value === null || value === undefined) return "—";
  if (value === 0n) return "0";
  const text = value.toString().padStart(19, "0");
  const whole = text.slice(0, -18).replace(/^0+(?=\d)/, "");
  if (whole !== "0") return formatTokenAmount(value, 18, digits);
  const fraction = text.slice(-18);
  const lead = fraction.search(/[1-9]/);
  return "0." + fraction.slice(0, lead + digits).replace(/0+$/, "");
}

/** A signed share, "+12.5%" or "-3%", for a price against book value. */
function signedPct(bps: bigint | number) {
  return Number(bps) > 0 ? "+" + pct(bps) : pct(bps);
}

function pct(bps: bigint | number | null | undefined) {
  if (bps === null || bps === undefined) return "—";
  const n = Number(bps);
  const whole = Math.trunc(n / 100);
  const rest = Math.abs(n % 100);
  return `${n < 0 && whole === 0 ? "-" : ""}${whole}${rest ? "." + String(rest).padStart(2, "0").replace(/0$/, "") : ""}%`;
}

function multiple(m: bigint | number) {
  const n = Number(m);
  return `${Math.trunc(n / 100)}${n % 100 ? "." + String(n % 100).padStart(2, "0").replace(/0$/, "") : ""}x`;
}

function short(address?: string | null) {
  if (!address) return "—";
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** A duration in at most two units ("3 min", "1 d 4 h"). */
function span(seconds: number | bigint, t: Translate) {
  const s = Math.max(0, Math.floor(Number(seconds)));
  if (s >= 365 * DAY && s % (365 * DAY) === 0) return t("units.years", undefined, { n: s / (365 * DAY) });
  const d = Math.floor(s / DAY), h = Math.floor((s % DAY) / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const parts = [d ? t("units.days", undefined, { n: d }) : "", h ? t("units.hours", undefined, { n: h }) : "",
    m ? t("units.minutes", undefined, { n: m }) : "", r ? t("units.seconds", undefined, { n: r }) : ""].filter(Boolean);
  return parts.length ? parts.slice(0, 2).join(" ") : t("units.seconds", undefined, { n: 0 });
}

/** Unix seconds as "YYYY-MM-DD HH:MM UTC". */
function utc(seconds: bigint | number) {
  const ms = Number(seconds) * 1000;
  if (!Number.isFinite(ms) || ms <= 0 || ms > 8.6e15) return "—";
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/** Share of `part` in `whole` as a 0-100 number for progress bars. */
function share(part: bigint, whole: bigint) {
  if (whole <= 0n) return 0;
  const s = Number((part * 10_000n) / whole) / 100;
  return Math.max(0, Math.min(100, s));
}

function ceilTo(value: bigint, step: bigint) {
  return value % step === 0n ? value : (value / step + 1n) * step;
}

// ─── Chain helpers ──────────────────────────────────────────────────────────────────────────────────────────────────

function withReads<T>(sdk: FlapChainSdk, read: (r: Reader) => Promise<T>): Promise<T> {
  return sdk.withDisplayReadBatch ? sdk.withDisplayReadBatch(read) : read(sdk);
}

function resolveLauncher(r: Reader, index: number): Promise<ResolvedContractHandle> {
  return r.resolveContract("launcher", [BigInt(index)]);
}

function resolveVault(r: Reader, token: Hex): Promise<ResolvedContractHandle> {
  return r.resolveContract("vault", [token]);
}

async function readTerms(r: Reader, index: number, launcher: Hex): Promise<Terms | null> {
  try {
    const handle = await resolveLauncher(r, index);
    if (handle.address.toLowerCase() !== launcher.toLowerCase()) return null;
    return await r.readContract<Terms>({ contract: handle, abi: launcherAbi, functionName: "terms", args: [] });
  } catch {
    return null;
  }
}

/** The newest `limit` covenants of the bound launcher factory, newest first, with their lens status and terms. */
async function loadCovenants(r: Reader, limit: number): Promise<{ total: number; items: Covenant[] }> {
  const [, totalRaw] = await r.readContract<readonly [readonly Hex[], bigint]>({ address: LENS, abi: lensAbi, functionName: "list", args: [LAUNCHER_FACTORY, 0n, 0n] });
  const total = Number(totalRaw);
  if (total === 0) return { total, items: [] };
  const offset = Math.max(0, total - limit);
  const [launchers] = await r.readContract<readonly [readonly Hex[], bigint]>({ address: LENS, abi: lensAbi, functionName: "list", args: [LAUNCHER_FACTORY, BigInt(offset), BigInt(limit)] });
  if (!launchers.length) return { total, items: [] };
  const statuses = await r.readContract<readonly Status[]>({ address: LENS, abi: lensAbi, functionName: "statuses", args: [launchers] });
  const terms = await Promise.all(launchers.map((l, i) => readTerms(r, offset + i, l)));
  const items = launchers.map((l, i) => ({ index: offset + i, status: statuses[i], terms: terms[i] }));
  return { total, items: items.reverse() };
}

/** The revert data an error carries, wherever the wallet or the SDK put it. */
function revertData(error: unknown): Hex | null {
  const seen = new Set<unknown>();
  let node: unknown = error;
  for (let depth = 0; node && typeof node === "object" && depth < 8 && !seen.has(node); depth++) {
    seen.add(node);
    const e = node as Record<string, unknown>;
    for (const v of [e.raw, e.data, e.signature]) {
      const inner = v && typeof v === "object" ? (v as Record<string, unknown>).data : v;
      if (typeof inner === "string" && /^0x[0-9a-fA-F]{8,}$/.test(inner)) return inner as Hex;
    }
    node = e.cause;
  }
  const text = error instanceof Error ? error.message : String(error);
  const m = /(0x[0-9a-fA-F]{8,})/.exec(text.slice(text.search(/signature|revert|data/i) + 1 || 0));
  return m ? (m[1] as Hex) : null;
}

/** The message key of each covenant error the app can name. */
const ERROR_KEYS: Record<string, string> = {
  "AgentNotFound": "errors.AgentNotFound", "AgentNotOwnedByTeam": "errors.AgentNotOwnedByTeam", "AgentRegistryMissing": "errors.AgentRegistryMissing",
  "BadExit": "errors.BadExit", "BadHeartbeat": "errors.BadHeartbeat", "BadRaise": "errors.BadRaise", "BadRelayer": "errors.BadRelayer",
  "BadSaleDuration": "errors.BadSaleDuration", "BadSplit": "errors.BadSplit", "BadSupply": "errors.BadSupply", "BadTap": "errors.BadTap", "BadTax": "errors.BadTax",
  "BadTaxDuration": "errors.BadTaxDuration", "BadTeamWallet": "errors.BadTeamWallet", "BadText": "errors.BadText", "BadTranches": "errors.BadTranches",
  "BadUnlock": "errors.BadUnlock", "InvalidData": "errors.InvalidData", "NameOrSymbolBlocked": "errors.NameOrSymbolBlocked",
  "NameScreenUnavailable": "errors.NameScreenUnavailable", "PoolSeedBelowFlapFloor": "errors.PoolSeedBelowFlapFloor", "QuoteNotEnabled": "errors.QuoteNotEnabled",
  "InsufficientGas": "errors.InsufficientGas", "InvalidConfig": "errors.InvalidConfig", "LaunchInProgress": "errors.LaunchInProgress", "NotRaising": "errors.NotRaising",
  "NothingToRefund": "errors.NothingToRefund", "RefundUnavailable": "errors.RefundUnavailable", "SaleClosed": "errors.SaleClosed", "SaleOpen": "errors.SaleOpen",
  "ZeroContribution": "errors.ZeroContribution", "Ended": "errors.Ended", "NotAbandoned": "errors.NotAbandoned", "NotLive": "errors.NotLive", "NothingToClaim": "errors.NothingToClaim",
};

const ERROR_SELECTORS = new Map(covenantErrorsAbi.map((e) => [toFunctionSelector(`${e.name}(${e.inputs.map((i) => i.type).join(",")})`), e.name]));

/** The covenant contracts' own reason for a refusal, in words, or null when the error carries none we know. */
function covenantReason(error: unknown, t: Translate): string | null {
  const data = revertData(error);
  let name: string | null = null;
  let args: readonly unknown[] = [];
  if (data) {
    try {
      const decoded = decodeErrorResult({ abi: covenantErrorsAbi, data });
      name = decoded.errorName;
      args = (decoded.args ?? []) as readonly unknown[];
    } catch {
      name = ERROR_SELECTORS.get(data.slice(0, 10).toLowerCase() as Hex) ?? null;
    }
  }
  if (!name) {
    const text = error instanceof Error ? error.message : String(error);
    name = covenantErrorsAbi.map((e) => e.name).find((n) => new RegExp(`\\b${n}\\b`).test(text)) ?? null;
  }
  if (!name) return null;
  const big = (i: number) => (typeof args[i] === "bigint" ? (args[i] as bigint) : null);
  switch (name) {
    case "PoolSeedBelowFlapFloor": {
      const minRaise = big(2);
      return minRaise === null ? t("errors.PoolSeedBelowFlapFloor") : t("errors.PoolSeedBelowFlapFloorAt", undefined, { min: bnb(ceilTo(minRaise, 10n ** 14n)) });
    }
    case "NameOrSymbolBlocked":
      return t("errors.NameOrSymbolBlocked", undefined, { word: typeof args[0] === "string" ? args[0] : "" });
    case "AgentNotOwnedByTeam":
      return t("errors.AgentNotOwnedByTeam", undefined, { owner: typeof args[1] === "string" ? short(args[1]) : "—" });
    default:
      return ERROR_KEYS[name] ? t(ERROR_KEYS[name]) : null;
  }
}

/** Address of a CREATE2 clone of `impl` deployed by `deployer` with `salt`, as the Portal deploys the token. */
function cloneInitHash(impl: Hex) {
  return keccak256(`0x${CLONE_HEAD}${impl.slice(2).toLowerCase()}${CLONE_TAIL}` as Hex, "bytes");
}

/** Mine a salt whose token address ends in 7777, yielding to the page between batches. About 65,536 tries on average. */
async function mineSalt(deployer: Hex, impl: Hex, cancelled: () => boolean, progress: (tries: number) => void) {
  const buf = new Uint8Array(85);
  buf[0] = 0xff;
  buf.set(hexToBytes(deployer), 1);
  buf.set(cloneInitHash(impl), 53);
  for (let i = 21; i < 45; i++) buf[i] = Math.floor(Math.random() * 256);
  let tries = 0;
  for (;;) {
    for (let k = 0; k < 2048; k++) {
      let c = tries;
      for (let j = 52; j >= 45; j--) { buf[j] = c % 256; c = Math.floor(c / 256); }
      tries++;
      const h = keccak256(buf, "bytes");
      if (h[30] === 0x77 && h[31] === 0x77) return { salt: bytesToHex(buf.slice(21, 53)), token: getAddress(bytesToHex(h.slice(12))), tries };
    }
    if (cancelled()) return null;
    progress(tries);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** The display state of a covenant: the contract state, with the raise's phases after its deadline. */
function phase(s: Status, now: number): { key: string; tone: "neutral" | "success" | "warning" | "danger" } {
  if (s.state === RAISING) {
    if (now < Number(s.saleDeadline)) return { key: "state.raising", tone: "success" };
    if (s.committed === 0n) return { key: "state.neverFunded", tone: "neutral" };
    return s.committed < s.minRaise ? { key: "state.belowMinimum", tone: "danger" } : { key: "state.awaitingFinalize", tone: "warning" };
  }
  if (s.state === FAILED) return { key: "state.failed", tone: "danger" };
  if (s.state === EXIT_ROUND) return { key: "state.exitRound", tone: "warning" };
  if (s.state === WIND_DOWN) return { key: "state.windDown", tone: "danger" };
  if (s.state === COOLDOWN) return { key: "state.cooldown", tone: "neutral" };
  return { key: STATE_KEYS[s.state] ?? "state.unknown", tone: "success" };
}

function launched(s: Status) {
  return s.state >= ACTIVE && !ZERO.test(s.vault);
}

// ─── Small UI pieces ────────────────────────────────────────────────────────────────────────────────────────────────

function Row({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-3 border-b border-white/[0.06] py-2 last:border-b-0">
      <div className="min-w-0 text-sm text-[#84888C]">{label}</div>
      <div className="min-w-0 text-right text-sm text-white">
        <div className="break-words">{value}</div>
        {hint ? <div className="mt-0.5 break-words text-xs text-[#84888C]">{hint}</div> : null}
      </div>
    </div>
  );
}

function Progress({ value, marker, tone = "lime" }: { value: number; marker?: number; tone?: "lime" | "teal" | "amber" }) {
  const color = tone === "teal" ? "bg-[#2EDEDB]" : tone === "amber" ? "bg-[#FFD166]" : "bg-[#D0FF00]";
  return (
    <div className="relative h-2 w-full overflow-hidden rounded-full bg-white/10">
      <div className={`h-full rounded-full ${color}`} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
      {marker !== undefined && marker > 0 && marker < 100 ? <div className="absolute top-0 h-full w-0.5 bg-white/70" style={{ left: `${marker}%` }} /> : null}
    </div>
  );
}

function AddressLine({ label, address }: { label: ReactNode; address: string }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-white/[0.06] py-2 last:border-b-0">
      <div className="min-w-0 text-sm text-[#84888C]">{label}</div>
      <div className="flex min-w-0 items-center gap-1">
        <span className="min-w-0 break-all text-right font-mono text-xs text-[#D4D4D4]">{address}</span>
        <CopyButton value={address} className="shrink-0" />
      </div>
    </div>
  );
}

/** The app's one surface: a Flap card, with an optional title row. */
function Panel({ title, icon, aside, children, className }: { title?: ReactNode; icon?: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={`flex min-w-0 flex-col rounded-[14px] border-white/10 ${className ?? ""}`}>
      {title ? (
        <CardHeader className="pb-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex min-w-0 items-center gap-2 text-sm sm:text-base">{icon}{title}</CardTitle>
            {aside}
          </div>
        </CardHeader>
      ) : null}
      <CardContent className={`flex min-w-0 flex-1 flex-col gap-3 ${title ? "" : "p-4 pt-4 sm:p-4 sm:pt-4"}`}>{children}</CardContent>
    </Card>
  );
}

function Section({ title, icon, children, aside }: { title: ReactNode; icon?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return <Panel title={title} icon={icon} aside={aside}>{children}</Panel>;
}

type Stat = { label: string; value: string; hint?: string; tone?: "default" | "primary" | "success" | "warning" };

/** The compact metric strip a screen opens with (at most four figures). */
function Stats({ items }: { items: Stat[] }) {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map((m) => <Metric key={m.label} label={m.label} value={m.value} hint={m.hint} tone={m.tone ?? "default"} />)}
    </div>
  );
}

function Field({ label, hint, issue, children }: { label: ReactNode; hint?: ReactNode; issue?: string | null; children: ReactNode }) {
  return (
    <label className="block min-w-0 space-y-1.5">
      <span className="block text-xs font-semibold uppercase tracking-normal text-[#84888C]">{label}</span>
      {children}
      {issue ? <span className="block text-xs text-[#FF8A91]">{issue}</span> : hint ? <span className="block text-xs text-[#84888C]">{hint}</span> : null}
    </label>
  );
}

function Notice({ tx, id }: { tx: TxState; id: string }) {
  if (tx.error?.key === id) return <Alert tone="danger">{tx.error.text}</Alert>;
  if (tx.done?.key === id) return <Alert tone="success">{tx.done.text}</Alert>;
  return null;
}

// ─── Transactions ───────────────────────────────────────────────────────────────────────────────────────────────────

type TxState = { busy: string | null; error: { key: string; text: string } | null; done: { key: string; text: string } | null };

function useTx(sdk: FlapChainSdk, t: Translate) {
  const lock = useRef(false);
  const [state, setState] = useState<TxState>({ busy: null, error: null, done: null });
  const messages = useMemo(() => ({ userRejected: t("errors.userRejected"), walletDisconnected: t("errors.walletDisconnected"), wrongNetwork: t("errors.wrongNetwork"),
    insufficientFunds: t("errors.insufficientFunds"), simulationFailed: t("errors.simulationFailed"), reverted: t("errors.reverted"), unknown: t("errors.transaction") }), [t]);

  /** Simulate, send, wait for the receipt and check it. Returns the receipt on success, null otherwise. */
  const run = useCallback(async (key: string, build: () => Promise<WriteRequest>, success: string) => {
    if (lock.current) return null;
    lock.current = true;
    setState({ busy: key, error: null, done: null });
    try {
      const request = await build();
      const simulation = await sdk.simulateContract(request);
      const hash = await sdk.writeContract({ ...simulation.request, ...(request.gas ? { gas: request.gas } : {}) });
      const receipt = await sdk.waitForTx(hash);
      if (receipt.status !== "success") { setState({ busy: null, error: { key, text: t("errors.reverted") }, done: null }); return null; }
      sdk.notify.success(success);
      setState({ busy: null, error: null, done: { key, text: success } });
      return receipt;
    } catch (error) {
      const reason = covenantReason(error, t);
      setState({ busy: null, error: { key, text: reason ?? handleTxError(error, messages) }, done: null });
      return null;
    } finally {
      lock.current = false;
    }
  }, [messages, sdk, t]);

  const fail = useCallback((key: string, text: string) => setState({ busy: null, error: { key, text }, done: null }), []);
  return { tx: state, run, fail };
}

// ─── The app ────────────────────────────────────────────────────────────────────────────────────────────────────────

export default function Component() {
  const sdk = useFlapSdk({ chainId: CHAIN_ID });
  const { wallet, i18n } = sdk;
  const t = i18n.t as Translate;

  const [tab, setTab] = useState<Tab>("explore");
  const [selected, setSelected] = useState<Hex | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [list, setList] = useState<{ total: number; items: Covenant[] } | null>(null);
  const [listError, setListError] = useState(false);
  const [factory, setFactory] = useState<FactoryInfo | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const [reload, setReload] = useState(0);
  const revision = useRef(0);
  const { tx, run, fail } = useTx(sdk, t);

  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 5000);
    return () => clearInterval(timer);
  }, []);

  // The bound factory: its profile, the platform commission it names and Flap's salt lock fee.
  useEffect(() => {
    let live = true;
    void withReads(sdk, async (r) => {
      const [profileName, profile, commission, saltFee, paired] = await Promise.all([
        r.readContract<string>({ address: LAUNCHER_FACTORY, abi: launcherFactoryAbi, functionName: "profileName", args: [] }).catch(() => ""),
        r.readContract<Profile>({ address: LAUNCHER_FACTORY, abi: launcherFactoryAbi, functionName: "profile", args: [] }).catch(() => null),
        r.readContract<Hex>({ address: LAUNCHER_FACTORY, abi: launcherFactoryAbi, functionName: "commissionReceiver", args: [] })
          .then((a): Commission => (ZERO.test(a) ? { kind: "zero" } : { kind: "set", receiver: a }))
          .catch((e: unknown): Commission => (/revert/i.test(e instanceof Error ? e.message : String(e)) ? { kind: "missing" } : { kind: "unknown" })),
        r.readContract<bigint>({ address: PORTAL, abi: portalAbi, functionName: "SALT_LOCK_FEE", args: [] }).catch(() => null),
        r.readContract<Hex>({ address: VAULT_FACTORY, abi: vaultFactoryAbi, functionName: "launcherFactory", args: [] })
          .then((a) => a.toLowerCase() === LAUNCHER_FACTORY.toLowerCase()).catch(() => null),
      ]);
      if (live) setFactory({ profileName, profile, commission, saltFee, paired });
    }).catch(() => { if (live) setFactory({ profileName: "", profile: null, commission: { kind: "unknown" }, saltFee: null, paired: null }); });
    return () => { live = false; };
  }, [sdk]);

  const loadList = useCallback(async () => {
    const current = ++revision.current;
    try {
      const result = await withReads(sdk, (r) => loadCovenants(r, limit));
      if (current !== revision.current) return;
      setList(result);
      setListError(false);
    } catch {
      if (current === revision.current) setListError(true);
    }
  }, [limit, sdk]);

  useEffect(() => {
    void loadList();
    const timer = setInterval(() => void loadList(), 30_000);
    return () => { clearInterval(timer); revision.current += 1; };
  }, [loadList, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const open = useCallback((launcher: Hex) => { setSelected(launcher); setTab("explore"); }, []);
  const writeBlock = !wallet.isConnected ? t("wallet.connectFirst") : wallet.isWrongNetwork ? t("wallet.wrongNetwork", undefined, { chain: wallet.requiredChainLabel }) : null;
  const ctx: Ctx = { sdk, t, factory, now, list, listError, tx, run, fail, writeBlock, refresh, open };

  const tabs: { id: Tab; label: string; icon: ReactNode }[] = [
    { id: "explore", label: t("tabs.explore"), icon: <Compass className="h-4 w-4" /> },
    { id: "launch", label: t("tabs.launch"), icon: <Rocket className="h-4 w-4" /> },
    { id: "positions", label: t("tabs.positions"), icon: <Wallet className="h-4 w-4" /> },
    { id: "rules", label: t("tabs.rules"), icon: <BookOpen className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen w-full bg-[#070808] px-4 py-5 text-white sm:px-6 sm:py-6">
      <div className="mx-auto w-full max-w-5xl space-y-4">
        <header className="min-w-0 space-y-3">
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-semibold tracking-normal">{t("app.title")}</h1>
                <StatusBadge tone="neutral">{wallet.requiredChainLabel}</StatusBadge>
                {factory?.profileName ? <StatusBadge tone={factory.profileName === "demo" ? "warning" : "success"}>{t(factory.profileName === "demo" ? "app.profileDemo" : "app.profileProduction")}</StatusBadge> : null}
              </div>
              <p className="max-w-3xl text-sm leading-6 text-[#D4D4D4]">{t("app.tagline")}</p>
            </div>
            <div className="flex min-w-0 items-center gap-2">
              {wallet.isConnected && wallet.address ? (
                <span className="rounded-[6px] border border-[#303236] bg-black px-2.5 py-1.5 font-mono text-xs text-[#D4D4D4]">{short(wallet.address)}</span>
              ) : (
                <Button size="sm" onClick={() => wallet.connect()}>{t("wallet.connect")}</Button>
              )}
            </div>
          </div>
          {wallet.isConnected && wallet.isWrongNetwork ? (
            <Alert tone="warning">
              <div className="flex flex-wrap items-center gap-3">
                <span>{t("wallet.wrongNetwork", undefined, { chain: wallet.requiredChainLabel })}</span>
                {wallet.canSwitchChain ? <Button size="sm" variant="outline" onClick={() => void wallet.switchChain().catch(() => undefined)}>{t("wallet.switch", undefined, { chain: wallet.requiredChainLabel })}</Button> : null}
              </div>
            </Alert>
          ) : null}
          <CommissionStrip ctx={ctx} />
          <nav className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="tablist" aria-label={t("tabs.label")}>
            {tabs.map((item) => (
              <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
                onClick={() => { setTab(item.id); if (item.id === "explore") setSelected(null); }}
                className={`flex min-w-0 items-center justify-center gap-2 rounded-[8px] border px-3 py-2 text-sm font-semibold uppercase ${tab === item.id ? "border-[#D0FF00]/70 bg-[#101400] text-[#D0FF00]" : "border-[#303236] bg-black text-[#D4D4D4] hover:text-[#D0FF00]"}`}>
                {item.icon}<span className="truncate">{item.label}</span>
              </button>
            ))}
          </nav>
        </header>

        {tab === "explore" ? (selected ? <Detail ctx={ctx} launcher={selected} onBack={() => setSelected(null)} /> : <Explore ctx={ctx} onMore={() => setLimit((n) => n + PAGE)} />)
          : tab === "launch" ? <Launch ctx={ctx} />
          : tab === "positions" ? <Positions ctx={ctx} />
          : <Rules ctx={ctx} />}
      </div>
    </div>
  );
}

type Ctx = {
  sdk: FlapChainSdk; t: Translate; factory: FactoryInfo | null; now: number;
  list: { total: number; items: Covenant[] } | null; listError: boolean;
  tx: TxState; run: ReturnType<typeof useTx>["run"]; fail: ReturnType<typeof useTx>["fail"];
  writeBlock: string | null; refresh: () => void; open: (launcher: Hex) => void;
};

// ─── Commission disclosure ──────────────────────────────────────────────────────────────────────────────────────────

function commissionReceiverText(c: Commission | undefined, t: Translate) {
  if (!c || c.kind === "unknown") return t("commission.receiverUnknown");
  if (c.kind === "missing") return t("commission.receiverMissing");
  if (c.kind === "zero") return t("commission.receiverZero");
  return c.receiver;
}

function CommissionStrip({ ctx }: { ctx: Ctx }) {
  const { t, factory } = ctx;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-[8px] border border-[#D0FF00]/30 bg-[#101400] px-3 py-2 text-xs leading-5 text-[#D4D4D4]">
      <span className="font-semibold uppercase text-[#D0FF00]">{t("commission.short")}</span>
      <span className="min-w-0 break-words">{t("commission.strip")}</span>
      <span className="min-w-0 break-all text-[#84888C]">{t("commission.receiverInline", undefined, { receiver: commissionReceiverText(factory?.commission, t) })}</span>
    </div>
  );
}

function CommissionPanel({ ctx }: { ctx: Ctx }) {
  const { t, factory } = ctx;
  const c = factory?.commission;
  return (
    <div className="space-y-2 rounded-[10px] border border-[#D0FF00]/40 bg-[#101400] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="success">{t("commission.short")}</StatusBadge>
        <span className="text-sm font-semibold text-white">{t("commission.title")}</span>
      </div>
      <p className="text-sm leading-6 text-[#D4D4D4]">{t("commission.body")}</p>
      {c?.kind === "set" ? <AddressLine label={t("commission.receiverLabel")} address={c.receiver} /> : <Row label={t("commission.receiverLabel")} value={commissionReceiverText(c, t)} />}
      {c?.kind === "missing" ? <p className="text-xs leading-5 text-[#FFD166]">{t("commission.missingNote")}</p> : null}
    </div>
  );
}

// ─── Explore ────────────────────────────────────────────────────────────────────────────────────────────────────────

const FILTERS = [
  { id: "all", label: "explore.filter.all" }, { id: "raising", label: "explore.filter.raising" },
  { id: "launched", label: "explore.filter.launched" }, { id: "ended", label: "explore.filter.ended" },
] as const;

function Explore({ ctx, onMore }: { ctx: Ctx; onMore: () => void }) {
  const { t, list, listError, now } = ctx;
  const [filter, setFilter] = useState<"all" | "raising" | "launched" | "ended">("all");
  const items = list?.items ?? [];
  const raising = items.filter((c) => c.status.state === RAISING && now < Number(c.status.saleDeadline));
  const live = items.filter((c) => launched(c.status) && c.status.state !== WIND_DOWN);
  const ended = items.filter((c) => c.status.state === FAILED || c.status.state === WIND_DOWN || (c.status.state === RAISING && now >= Number(c.status.saleDeadline)));
  const treasury = items.reduce((sum, c) => sum + c.status.treasury, 0n);
  const shown = filter === "raising" ? raising : filter === "launched" ? live : filter === "ended" ? ended : items;

  return (
    <div className="space-y-4">
      <Stats items={[
        { label: t("explore.covenants"), value: list ? String(list.total) : "—" },
        { label: t("explore.raising"), value: list ? String(raising.length) : "—", tone: "primary" },
        { label: t("explore.launched"), value: list ? String(live.length) : "—", tone: "success" },
        { label: t("explore.treasury"), value: list ? `${bnb(treasury, 3)} BNB` : "—" },
      ]} />
      <div className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" onClick={() => setFilter(f.id)} aria-pressed={filter === f.id}
            className={`rounded-[6px] border px-3 py-1.5 text-xs font-semibold uppercase ${filter === f.id ? "border-[#D0FF00]/70 text-[#D0FF00]" : "border-[#303236] text-[#84888C] hover:text-white"}`}>
            {t(f.label)}
          </button>
        ))}
      </div>
      {listError && !list ? <Alert tone="danger">{t("errors.read")}</Alert> : null}
      {!list && !listError ? <Alert>{t("explore.loading")}</Alert> : null}
      {list && list.total === 0 ? <Alert>{t("explore.empty")}</Alert> : null}
      {list && list.total > 0 && shown.length === 0 ? <Alert>{t("explore.emptyFilter")}</Alert> : null}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
        {shown.map((c) => <CovenantCard key={c.status.launcher} ctx={ctx} covenant={c} />)}
      </div>
      {list && list.total > items.length ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-[#84888C]">{t("explore.showing", undefined, { shown: items.length, total: list.total })}</span>
          <Button size="sm" variant="outline" onClick={onMore}>{t("explore.more")}</Button>
        </div>
      ) : null}
    </div>
  );
}

function CovenantCard({ ctx, covenant }: { ctx: Ctx; covenant: Covenant }) {
  const { t, now, open } = ctx;
  const s = covenant.status;
  const p = phase(s, now);
  const name = covenant.terms?.name || short(s.launcher);
  const symbol = covenant.terms?.symbol;
  const isLaunched = launched(s);
  return (
    <Panel>
        <div className="min-w-0 space-y-2">
          <div className="flex min-w-0 items-baseline justify-between gap-2">
            <div className="min-w-0 truncate text-base font-semibold text-white">{name}</div>
            <div className="shrink-0 text-xs text-[#84888C]">{symbol ? `$${symbol}` : t("explore.termsUnavailable")}</div>
          </div>
          <StatusBadge tone={p.tone}>{t(p.key)}</StatusBadge>
        </div>
        {s.agentId > 0n ? (
          <div className="flex items-center gap-1.5 text-xs text-[#2EDEDB]"><Bot className="h-3.5 w-3.5" />{t("agent.badge", undefined, { id: s.agentId.toString() })}</div>
        ) : null}
        {isLaunched ? (
          <div className="grid grid-cols-2 gap-2 text-sm">
            <div className="min-w-0"><div className="text-xs text-[#84888C]">{t("labels.treasury")}</div><div className="truncate">{bnb(s.treasury)} BNB</div></div>
            <div className="min-w-0"><div className="text-xs text-[#84888C]">{t("labels.bookValue")}</div><div className="truncate">{perToken(s.bookValue)}</div></div>
            <div className="min-w-0"><div className="text-xs text-[#84888C]">{t("labels.premium")}</div><div className="truncate">{s.spotBnb > 0n && s.bookValue > 0n ? signedPct(s.premiumBps) : "—"}</div></div>
            <div className="min-w-0"><div className="text-xs text-[#84888C]">{t("labels.exitStreak")}</div><div className="truncate">{s.exitStreakNeeded > 0n ? `${Math.round(share(s.exitStreak, s.exitStreakNeeded))}%` : "—"}</div></div>
          </div>
        ) : (
          <div className="space-y-2">
            <Progress value={share(s.committed, s.cap)} marker={share(s.minRaise, s.cap)} />
            <div className="flex min-w-0 flex-wrap justify-between gap-1 text-xs text-[#84888C]">
              <span>{t("raise.committedOf", undefined, { committed: bnb(s.committed), cap: bnb(s.cap) })}</span>
              <span>{t("raise.min", undefined, { min: bnb(s.minRaise) })}</span>
            </div>
            <div className="text-xs text-[#D4D4D4]">
              {s.state === RAISING && now < Number(s.saleDeadline) ? <>{t("raise.endsIn")} <Countdown targetTimeMs={Number(s.saleDeadline) * 1000} /></> : t("raise.endedAt", undefined, { time: utc(s.saleDeadline) })}
            </div>
          </div>
        )}
        <div className="mt-auto">
          <Button size="sm" variant="secondary" className="w-full" onClick={() => open(s.launcher)}>{t("actions.open")}</Button>
        </div>
    </Panel>
  );
}

// ─── Covenant detail ────────────────────────────────────────────────────────────────────────────────────────────────

type DetailData = {
  covenant: Covenant;
  user: { contributed: bigint; refund: bigint; allocation: bigint; refunded: boolean; claimable: bigint; downside: Downside | null; balance: bigint | null } | null;
  retryUntil: bigint | null;
  issuer: Issuer | null;
  agentOwner: Hex | null;
  vaultOk: boolean | null;
  description: string | null;
};

function parseTax(text: string | null) {
  if (!text) return null;
  const live = /Trading tax \(buy ([0-9.]+%), sell ([0-9.]+%)\)[^.]*? until (\d{4}-\d{2}-\d{2}) UTC/.exec(text);
  if (live) return { buy: live[1], sell: live[2], end: live[3], ended: false };
  const ended = /Trading tax ended on (\d{4}-\d{2}-\d{2}) UTC/.exec(text);
  return ended ? { buy: "", sell: "", end: ended[1], ended: true } : null;
}

async function loadDetail(r: Reader, covenant: Covenant, user: Hex | undefined): Promise<DetailData> {
  const [fresh] = await r.readContract<readonly Status[]>({ address: LENS, abi: lensAbi, functionName: "statuses", args: [[covenant.status.launcher]] });
  const status = fresh ?? covenant.status;
  const handle = await resolveLauncher(r, covenant.index);
  if (handle.address.toLowerCase() !== status.launcher.toLowerCase()) throw new Error("launcher index moved");
  const terms = covenant.terms ?? (await r.readContract<Terms>({ contract: handle, abi: launcherAbi, functionName: "terms", args: [] }).catch(() => null));
  const retryUntil = await r.readContract<bigint>({ contract: handle, abi: launcherAbi, functionName: "launchRetryUntil", args: [] }).catch(() => null);
  let vault: ResolvedContractHandle | null = null;
  let vaultOk: boolean | null = null;
  let description: string | null = null;
  let issuer: Issuer | null = null;
  if (launched(status)) {
    try {
      vault = await resolveVault(r, status.token);
      const owner = await r.readContract<Hex>({ contract: vault, abi: vaultAbi, functionName: "launcher", args: [] });
      vaultOk = vault.address.toLowerCase() === status.vault.toLowerCase() && owner.toLowerCase() === status.launcher.toLowerCase();
      if (!vaultOk) vault = null;
    } catch {
      vault = null;
      vaultOk = false;
    }
    [description, issuer] = await Promise.all([
      vault ? r.readContract<string>({ contract: vault, abi: vaultAbi, functionName: "description", args: [] }).catch(() => null) : Promise.resolve(null),
      r.readContract<Issuer>({ address: LENS, abi: lensAbi, functionName: "issuer", args: [status.vault] }).catch(() => null),
    ]);
  }
  let agentOwner: Hex | null = null;
  if (status.agentId > 0n && !issuer) {
    agentOwner = await r.readContract<Hex>({ address: IDENTITY_REGISTRY, abi: identityAbi, functionName: "ownerOf", args: [status.agentId] }).catch(() => null);
  }
  let holder: DetailData["user"] = null;
  if (user) {
    const [contributed, refund, allocation, refunded] = await Promise.all([
      r.readContract<bigint>({ contract: handle, abi: launcherAbi, functionName: "contributions", args: [user] }),
      r.readContract<bigint>({ contract: handle, abi: launcherAbi, functionName: "refundOf", args: [user] }),
      r.readContract<bigint>({ contract: handle, abi: launcherAbi, functionName: "allocationOf", args: [user] }),
      r.readContract<boolean>({ contract: handle, abi: launcherAbi, functionName: "refunded", args: [user] }),
    ]);
    let claimable = 0n;
    let downside: Downside | null = null;
    if (vault) {
      [claimable, downside] = await Promise.all([
        r.readContract<bigint>({ contract: vault, abi: vaultAbi, functionName: "claimableTokens", args: [user] }).catch(() => 0n),
        r.readContract<Downside>({ address: LENS, abi: lensAbi, functionName: "downside", args: [status.vault, user, 0n] }).catch(() => null),
      ]);
    }
    holder = { contributed, refund, allocation, refunded, claimable, downside, balance: downside ? downside.tokens - claimable : null };
  }
  return { covenant: { ...covenant, status, terms }, user: holder, retryUntil, issuer, agentOwner, vaultOk, description };
}

function Detail({ ctx, launcher, onBack }: { ctx: Ctx; launcher: Hex; onBack: () => void }) {
  const { sdk, t, list, now, tx, run, writeBlock, refresh } = ctx;
  const wallet = sdk.wallet;
  const user = wallet.isConnected && !wallet.isWrongNetwork ? wallet.address : undefined;
  const base = list?.items.find((c) => c.status.launcher.toLowerCase() === launcher.toLowerCase()) ?? null;
  const [data, setData] = useState<DetailData | null>(null);
  const [error, setError] = useState(false);
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<readonly [bigint, bigint, bigint] | null>(null);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [tick, setTick] = useState(0);
  const revision = useRef(0);
  // The list refreshes every 30 s; the detail keys on the launcher and its index, and reads the rest from the ref.
  const baseRef = useRef(base);
  baseRef.current = base;
  const index = base ? base.index : -1;

  const load = useCallback(async () => {
    const covenant = baseRef.current;
    if (!covenant) return;
    const current = ++revision.current;
    try {
      const result = await withReads(sdk, (r) => loadDetail(r, covenant, user));
      if (current === revision.current) { setData(result); setError(false); }
    } catch {
      if (current === revision.current) setError(true);
    }
    if (user) sdk.getBalance(user).then((b) => { if (current === revision.current) setBalance(b); }).catch(() => undefined);
  }, [sdk, user]);

  useEffect(() => {
    if (index < 0) return;
    void load();
    const timer = setInterval(() => void load(), 30_000);
    return () => { clearInterval(timer); revision.current += 1; };
  }, [index, load, tick]);

  const value = useMemo(() => {
    if (!amount.trim()) return null;
    try { const v = parseTokenAmount(amount.trim(), 18); return v > 0n ? v : 0n; } catch { return -1n; }
  }, [amount]);

  useEffect(() => {
    let live = true;
    setPreview(null);
    if (index < 0 || !user || value === null || value <= 0n) return;
    const handle = setTimeout(() => {
      void withReads(sdk, async (r) => {
        const launcherHandle = await resolveLauncher(r, index);
        return r.readContract<readonly [bigint, bigint, bigint]>({ contract: launcherHandle, abi: launcherAbi, functionName: "previewCommit", args: [user, value] });
      }).then((p) => { if (live) setPreview(p); }).catch(() => undefined);
    }, 400);
    return () => { live = false; clearTimeout(handle); };
  }, [index, sdk, user, value]);

  if (!base) return (
    <div className="space-y-3">
      <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" />{t("actions.back")}</Button>
      <Alert>{t("detail.looking")}</Alert>
    </div>
  );

  const c = data?.covenant ?? base;
  const s = c.status;
  const terms = c.terms;
  const p = phase(s, now);
  const isLaunched = launched(s);
  const saleOpen = s.state === RAISING && now < Number(s.saleDeadline);
  const canFinalize = s.state === RAISING && now >= Number(s.saleDeadline);
  const u = data?.user ?? null;
  const tax = parseTax(data?.description ?? null);
  const after = async () => { setAmount(""); setTick((n) => n + 1); refresh(); };

  const launcherWrite = async (functionName: "contribute" | "finalize" | "claimRefund", extra: Partial<WriteRequest> = {}): Promise<WriteRequest> => {
    const handle = await resolveLauncher(sdk, base.index);
    if (handle.address.toLowerCase() !== s.launcher.toLowerCase()) throw new Error(t("errors.launcherMoved"));
    return { contract: handle, abi: launcherAbi, functionName, args: [], ...extra };
  };
  const vaultWrite = async (functionName: "claimTokens" | "declareAbandoned"): Promise<WriteRequest> => {
    const handle = await resolveVault(sdk, s.token);
    if (handle.address.toLowerCase() !== s.vault.toLowerCase()) throw new Error(t("errors.vaultMismatch"));
    return { contract: handle, abi: vaultAbi, functionName, args: [] };
  };

  const overCap = value !== null && value > 0n && value > CONTRIBUTE_MAX_VALUE_WEI;
  const overBalance = value !== null && value > 0n && balance !== null && value > balance;
  const commitIssue = value === -1n ? t("raise.amountInvalid") : value === 0n ? t("raise.amountZero") : overCap ? t("raise.amountOverCap", undefined, { cap: bnb(CONTRIBUTE_MAX_VALUE_WEI) }) : overBalance ? t("raise.amountOverBalance") : null;

  return (
    <div className="space-y-4">
      <Button size="sm" variant="ghost" onClick={onBack}><ArrowLeft className="h-4 w-4" />{t("actions.back")}</Button>
      <Panel>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="break-words text-xl font-semibold text-white">{terms?.name || short(s.launcher)}</h2>
            <div className="text-sm text-[#84888C]">{terms?.symbol ? `$${terms.symbol}` : t("explore.termsUnavailable")}</div>
          </div>
          <StatusBadge tone={p.tone}>{t(p.key)}</StatusBadge>
        </div>
        {error ? <Alert tone="danger">{t("errors.read")}</Alert> : null}
        <IssuerBlock ctx={ctx} status={s} issuer={data?.issuer ?? null} agentOwner={data?.agentOwner ?? null} />
      </Panel>

      {!isLaunched ? (
        <Section title={t("raise.title")} icon={<Rocket className="h-4 w-4 text-[#D0FF00]" />}>
          <Progress value={share(s.committed, s.cap)} marker={share(s.minRaise, s.cap)} />
          <Stats items={[
            { label: t("raise.committed"), value: `${bnb(s.committed)} BNB`, hint: s.committed >= s.minRaise ? t("raise.minReached") : t("raise.minNotReached"), tone: s.committed >= s.minRaise ? "primary" : "default" },
            { label: t("raise.minimum"), value: `${bnb(s.minRaise)} BNB` },
            { label: t("raise.cap"), value: `${bnb(s.cap)} BNB` },
            { label: t("raise.contributors"), value: s.contributorCount.toString() },
          ]} />
          <Row label={saleOpen ? t("raise.endsIn") : t("raise.ended")} value={saleOpen ? <Countdown targetTimeMs={Number(s.saleDeadline) * 1000} /> : utc(s.saleDeadline)} hint={saleOpen ? utc(s.saleDeadline) : undefined} />
          <p className="text-xs leading-5 text-[#84888C]">{t("raise.rules")}</p>
          {saleOpen ? (
            <div className="space-y-3 rounded-[10px] border border-white/10 bg-white/[0.03] p-3">
              <Field label={t("raise.amountLabel")} issue={commitIssue} hint={balance !== null ? t("raise.balance", undefined, { balance: bnb(balance) }) : t("raise.noWithdraw")}>
                <Input inputMode="decimal" placeholder={t("raise.amountPlaceholder")} value={amount} onChange={(e) => setAmount(e.target.value)} />
              </Field>
              {preview ? <p className="text-xs leading-5 text-[#D4D4D4]">{t("raise.preview", undefined, { keep: bnb(preview[0]), tokens: tokens(preview[1]), refund: bnb(preview[2]) })}</p> : null}
              <p className="text-xs leading-5 text-[#84888C]">{t("raise.noWithdraw")}</p>
              {writeBlock ? <Alert>{writeBlock}</Alert> : null}
              <Button className="w-full sm:w-auto" disabled={!!writeBlock || !!commitIssue || value === null || value <= 0n || tx.busy !== null} loading={tx.busy === "contribute"}
                onClick={() => void run("contribute", () => launcherWrite("contribute", { value: value! }), t("messages.contributed")).then((r) => { if (r) void after(); })}>
                {t("actions.commit")}
              </Button>
              <Notice tx={tx} id="contribute" />
            </div>
          ) : null}
          {canFinalize ? (
            <div className="space-y-3 rounded-[10px] border border-white/10 bg-white/[0.03] p-3">
              <p className="text-sm leading-6 text-[#D4D4D4]">{s.committed === 0n ? t("raise.finalizeEmpty") : s.committed < s.minRaise ? t("raise.finalizeFails") : t("raise.finalizeLaunches")}</p>
              <p className="text-xs leading-5 text-[#84888C]">{t("raise.finalizeGas")}</p>
              {data?.retryUntil ? <p className="text-xs leading-5 text-[#84888C]">{now < Number(data.retryUntil) ? t("raise.retryUntil", undefined, { time: utc(data.retryUntil) }) : t("raise.retryPassed")}</p> : null}
              {writeBlock ? <Alert>{writeBlock}</Alert> : null}
              <Button className="w-full sm:w-auto" disabled={!!writeBlock || tx.busy !== null} loading={tx.busy === "finalize"}
                onClick={() => void run("finalize", () => launcherWrite("finalize", { gas: FINALIZE_GAS }), t("messages.finalized")).then((r) => { if (r) void after(); })}>
                {t("actions.finalize")}
              </Button>
              <Notice tx={tx} id="finalize" />
            </div>
          ) : null}
        </Section>
      ) : (
        <VaultPanel ctx={ctx} status={s} tax={tax} vaultOk={data?.vaultOk ?? null} />
      )}

      <Section title={t("position.title")} icon={<Wallet className="h-4 w-4 text-[#D0FF00]" />}>
        {!user ? <Alert>{writeBlock ?? t("wallet.connectFirst")}</Alert> : !u ? <Alert>{t("detail.loading")}</Alert> : (
          <>
            <Row label={t("position.committed")} value={`${bnb(u.contributed)} BNB`} />
            {isLaunched ? <Row label={t("position.allocation")} value={tokens(u.allocation)} hint={u.claimable > 0n ? t("position.claimableHint") : u.allocation > 0n ? t("position.claimed") : undefined} /> : null}
            {s.state !== RAISING ? <Row label={t("position.refund")} value={u.refunded ? t("position.refunded") : `${bnb(u.refund)} BNB`} /> : null}
            {u.downside ? (
              <>
                <Row label={t("position.tokens")} value={tokens(u.downside.tokens)} hint={u.balance !== null ? t("position.tokensHint", undefined, { balance: tokens(u.balance), claimable: tokens(u.claimable) }) : undefined} />
                <Row label={t("position.atBook")} value={`${bnb(u.downside.atBookNet)} BNB`} hint={t("position.atBookHint")} />
                <Row label={t("position.redeemNow")} value={`${bnb(u.downside.redeemNow)} BNB`} hint={s.state === EXIT_ROUND || s.state === WIND_DOWN ? t("position.redeemOpen") : t("position.redeemClosed")} />
              </>
            ) : null}
            {(s.state === EXIT_ROUND || s.state === WIND_DOWN) && u.downside && u.downside.tokens > 0n ? <Alert tone="warning">{t("position.redeemOnVaultPage")}</Alert> : null}
            <div className="flex flex-wrap gap-2">
              {s.state !== RAISING && u.refund > 0n && !u.refunded ? (
                <Button size="sm" disabled={!!writeBlock || tx.busy !== null} loading={tx.busy === "claimRefund"}
                  onClick={() => void run("claimRefund", () => launcherWrite("claimRefund"), t("messages.refunded")).then((r) => { if (r) void after(); })}>
                  {t("actions.claimRefund", undefined, { amount: bnb(u.refund) })}
                </Button>
              ) : null}
              {u.claimable > 0n && data?.vaultOk ? (
                <Button size="sm" disabled={!!writeBlock || tx.busy !== null} loading={tx.busy === "claimTokens"}
                  onClick={() => void run("claimTokens", () => vaultWrite("claimTokens"), t("messages.claimed")).then((r) => { if (r) void after(); })}>
                  {t("actions.claimTokens", undefined, { amount: tokens(u.claimable) })}
                </Button>
              ) : null}
            </div>
            <Notice tx={tx} id="claimRefund" />
            <Notice tx={tx} id="claimTokens" />
          </>
        )}
      </Section>

      {isLaunched && s.abandonable && s.state !== WIND_DOWN ? (
        <Section title={t("abandon.title")} icon={<Landmark className="h-4 w-4 text-[#FF8A91]" />}>
          <p className="text-sm leading-6 text-[#D4D4D4]">{t("abandon.body", undefined, { deadline: utc(s.heartbeatDeadline) })}</p>
          {writeBlock ? <Alert>{writeBlock}</Alert> : null}
          <Button variant="destructive" disabled={!!writeBlock || tx.busy !== null || !data?.vaultOk} loading={tx.busy === "declareAbandoned"}
            onClick={() => void run("declareAbandoned", () => vaultWrite("declareAbandoned"), t("messages.abandoned")).then((r) => { if (r) void after(); })}>
            {t("actions.declareAbandoned")}
          </Button>
          <Notice tx={tx} id="declareAbandoned" />
        </Section>
      ) : null}

      {terms ? <TermsPanel ctx={ctx} terms={terms} /> : null}

      <Section title={t("contracts.title")} icon={<ShieldCheck className="h-4 w-4 text-[#D0FF00]" />}>
        <AddressLine label={t("contracts.launcher")} address={s.launcher} />
        {isLaunched ? <AddressLine label={t("contracts.vault")} address={s.vault} /> : null}
        {isLaunched ? <AddressLine label={t("contracts.token")} address={s.token} /> : null}
        {isLaunched && !ZERO.test(s.pair) ? <AddressLine label={t("contracts.pair")} address={s.pair} /> : null}
        <AddressLine label={t("contracts.team")} address={s.teamWallet} />
        <AddressLine label={t("contracts.factory")} address={LAUNCHER_FACTORY} />
        {data?.vaultOk === false ? <Alert tone="danger">{t("errors.vaultMismatch")}</Alert> : null}
        <p className="text-xs leading-5 text-[#84888C]">{t("guardian.short")}</p>
      </Section>
    </div>
  );
}

function IssuerBlock({ ctx, status, issuer, agentOwner }: { ctx: Ctx; status: Status; issuer: Issuer | null; agentOwner: Hex | null }) {
  const { t } = ctx;
  if (status.agentId === 0n) return <p className="text-sm text-[#84888C]">{t("agent.human")}</p>;
  const owner = issuer?.agentOwner ?? agentOwner;
  const bound = issuer ? issuer.agentBound : owner ? owner.toLowerCase() === status.teamWallet.toLowerCase() : null;
  return (
    <div className="space-y-2 rounded-[10px] border border-[#2EDEDB]/40 bg-[#061615] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Bot className="h-4 w-4 text-[#2EDEDB]" />
        <span className="text-sm font-semibold text-white">{t("agent.title", undefined, { id: status.agentId.toString() })}</span>
        {bound === null ? null : <StatusBadge tone={bound ? "success" : "danger"}>{bound ? t("agent.bound") : t("agent.unbound")}</StatusBadge>}
      </div>
      <p className="text-xs leading-5 text-[#D4D4D4]">{t("agent.body")}</p>
      {owner && !ZERO.test(owner) ? <AddressLine label={t("agent.owner")} address={owner} /> : null}
      {issuer?.agentURI ? <Row label={t("agent.uri")} value={<span className="break-all font-mono text-xs">{issuer.agentURI}</span>} /> : null}
      {issuer ? <Row label={t("agent.record")} value={t("agent.recordValue", undefined, { outcomes: issuer.outcomesFromThisVault.toString(), reports: issuer.reportsPosted.toString() })} /> : null}
    </div>
  );
}

function VaultPanel({ ctx, status: s, tax, vaultOk }: { ctx: Ctx; status: Status; tax: ReturnType<typeof parseTax>; vaultOk: boolean | null }) {
  const { t, now } = ctx;
  const round = s.state === EXIT_ROUND;
  const cooldown = s.state === COOLDOWN;
  return (
    <Section title={t("vault.title")} icon={<Landmark className="h-4 w-4 text-[#D0FF00]" />}>
      <Stats items={[
        { label: t("labels.treasury"), value: `${bnb(s.treasury)} BNB`, tone: "primary" },
        { label: t("labels.bookValue"), value: perToken(s.bookValue), hint: t("vault.perToken") },
        { label: t("labels.salePrice"), value: perToken(s.salePriceBnb), hint: t("vault.perToken") },
        { label: t("labels.spot"), value: s.spotBnb > 0n ? perToken(s.spotBnb) : "—", hint: s.spotBnb > 0n && s.bookValue > 0n ? t("vault.premium", undefined, { premium: signedPct(s.premiumBps) }) : t("vault.perToken") },
      ]} />
      {round ? <Alert tone="warning">{t("vault.roundOpen", undefined, { end: utc(s.roundEnd) })}</Alert> : null}
      {cooldown ? <Alert>{t("vault.cooldown", undefined, { end: utc(s.cooldownEnd) })}</Alert> : null}
      {s.state === WIND_DOWN ? <Alert tone="danger">{t("vault.windDown")}</Alert> : null}
      {s.disclosurePaused ? <Alert tone="warning">{t("vault.tapPaused")}</Alert> : null}
      <div>
        <div className="mb-1 flex justify-between text-xs text-[#84888C]"><span>{t("labels.exitStreak")}</span><span>{span(s.exitStreak, t)} / {span(s.exitStreakNeeded, t)}</span></div>
        <Progress value={share(s.exitStreak, s.exitStreakNeeded)} tone="amber" />
        <p className="mt-1 text-xs leading-5 text-[#84888C]">{t("vault.streakHelp", undefined, { streak: span(s.exitStreakNeeded, t) })}</p>
      </div>
      <Row label={t("vault.redeemable")} value={tokens(s.redeemableSupply)} />
      <Row label={t("vault.tap")} value={t("vault.tapValue", undefined, { usd: usd(s.tapUsdPer30d), cap: bnb(s.tapCapPer30d) })} hint={t("vault.tapPaid", undefined, { paid: bnb(s.tapPaid), owed: bnb(s.owedTeam) })} />
      <Row label={t("vault.revenue")} value={`${bnb(s.totalRevenue)} BNB`} hint={t("vault.redeemed", undefined, { redeemed: bnb(s.totalRedeemed) })} />
      <Row label={t("vault.heartbeat")} value={utc(s.heartbeatDeadline)} hint={s.abandonable ? t("vault.lapsed") : Number(s.heartbeatDeadline) > now ? t("vault.heartbeatHint") : undefined} />
      {tax ? <Row label={t("vault.tax")} value={tax.ended ? t("vault.taxEnded", undefined, { end: tax.end }) : t("vault.taxValue", undefined, { buy: tax.buy, sell: tax.sell, end: tax.end })} hint={t("vault.taxHint")} /> : null}
      {s.tranches.length ? (
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase text-[#84888C]">{t("vault.tranches")}</div>
          {s.tranches.map((tr, i) => (
            <div key={i} className="space-y-1">
              <div className="flex flex-wrap justify-between gap-2 text-xs text-[#D4D4D4]">
                <span>{t("vault.tranche", undefined, { n: i + 1, multiple: multiple(tr.multiple), amount: tokens(tr.amount) })}</span>
                <span>{tr.unlocked ? t("vault.unlocked") : `${span(tr.progress, t)} / ${span(tr.window, t)}`}</span>
              </div>
              <Progress value={tr.unlocked ? 100 : share(tr.progress, tr.window)} tone="teal" />
            </div>
          ))}
        </div>
      ) : null}
      {vaultOk === false ? <Alert tone="danger">{t("errors.vaultMismatch")}</Alert> : null}
      <p className="text-xs leading-5 text-[#84888C]">{t("vault.teamOnVaultPage")}</p>
    </Section>
  );
}

function TermsPanel({ ctx, terms }: { ctx: Ctx; terms: Terms }) {
  const { t } = ctx;
  const team = 10_000 - terms.saleBps - terms.poolBps;
  return (
    <Section title={t("terms.title")} icon={<BookOpen className="h-4 w-4 text-[#D0FF00]" />}>
      <Row label={t("terms.supply")} value={tokens(terms.totalSupply)} hint={t("terms.split", undefined, { sale: pct(terms.saleBps), pool: pct(terms.poolBps), team: pct(team) })} />
      <Row label={t("terms.tranches")} value={terms.trancheBps.length ? terms.trancheBps.map((b, i) => `${pct(b)} @ ${multiple(terms.trancheMultiple[i] ?? 0)}`).join(" · ") : "—"} />
      <Row label={t("terms.raise")} value={t("terms.raiseValue", undefined, { min: bnb(terms.minRaise), cap: bnb(terms.cap) })} hint={t("terms.saleDuration", undefined, { d: span(terms.saleDuration, t) })} />
      <Row label={t("terms.tax")} value={t("terms.taxValue", undefined, { buy: pct(terms.buyTaxBps), sell: pct(terms.sellTaxBps) })} hint={t("terms.taxDuration", undefined, { d: span(terms.taxDuration, t) })} />
      <Row label={t("terms.tap")} value={t("terms.tapValue", undefined, { usd: usd(terms.tapUsdPer30d), cap: pct(terms.tapCapBps) })} />
      <Row label={t("terms.unlock")} value={terms.cliff > 0 ? t("terms.unlockValue", undefined, { window: span(terms.unlockWindow, t), cliff: span(terms.cliff, t) }) : t("terms.unlockValueNoCliff", undefined, { window: span(terms.unlockWindow, t) })} />
      <Row label={t("terms.exit")} value={t("terms.exitValue", undefined, { streak: span(terms.exitStreak, t), round: span(terms.roundLength, t), cooldown: span(terms.cooldown, t), fee: pct(terms.exitFeeBps) })} />
      <Row label={t("terms.heartbeat")} value={span(terms.heartbeat, t)} />
      <Row label={t("terms.relayer")} value={ZERO.test(terms.reportRelayer) ? t("terms.relayerNone") : short(terms.reportRelayer)} />
    </Section>
  );
}

// ─── Positions ──────────────────────────────────────────────────────────────────────────────────────────────────────

type Position = { covenant: Covenant; contributed: bigint; refund: bigint; refunded: boolean; allocation: bigint; claimable: bigint; downside: Downside | null };

async function loadPositions(r: Reader, items: Covenant[], user: Hex): Promise<Position[]> {
  const out = await Promise.all(items.map(async (c): Promise<Position | null> => {
    try {
      const handle = await resolveLauncher(r, c.index);
      if (handle.address.toLowerCase() !== c.status.launcher.toLowerCase()) return null;
      const [contributed, refund, refunded, allocation] = await Promise.all([
        r.readContract<bigint>({ contract: handle, abi: launcherAbi, functionName: "contributions", args: [user] }),
        r.readContract<bigint>({ contract: handle, abi: launcherAbi, functionName: "refundOf", args: [user] }),
        r.readContract<boolean>({ contract: handle, abi: launcherAbi, functionName: "refunded", args: [user] }),
        r.readContract<bigint>({ contract: handle, abi: launcherAbi, functionName: "allocationOf", args: [user] }),
      ]);
      let claimable = 0n;
      let downside: Downside | null = null;
      if (launched(c.status)) {
        downside = await r.readContract<Downside>({ address: LENS, abi: lensAbi, functionName: "downside", args: [c.status.vault, user, 0n] }).catch(() => null);
        if (allocation > 0n) {
          const vault = await resolveVault(r, c.status.token).catch(() => null);
          if (vault && vault.address.toLowerCase() === c.status.vault.toLowerCase()) {
            claimable = await r.readContract<bigint>({ contract: vault, abi: vaultAbi, functionName: "claimableTokens", args: [user] }).catch(() => 0n);
          }
        }
      }
      if (contributed === 0n && (!downside || downside.tokens === 0n)) return null;
      return { covenant: c, contributed, refund, refunded, allocation, claimable, downside };
    } catch {
      return null;
    }
  }));
  return out.filter((p): p is Position => p !== null);
}

function Positions({ ctx }: { ctx: Ctx }) {
  const { sdk, t, list, now, open, writeBlock } = ctx;
  const wallet = sdk.wallet;
  const user = wallet.isConnected && !wallet.isWrongNetwork ? wallet.address : undefined;
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    setPositions(null);
    setError(false);
    if (!user || !list) return;
    void withReads(sdk, (r) => loadPositions(r, list.items, user))
      .then((p) => { if (live) setPositions(p); })
      .catch(() => { if (live) setError(true); });
    return () => { live = false; };
  }, [list, sdk, user]);

  if (!user) return (
    <Section title={t("positions.title")} icon={<Wallet className="h-4 w-4 text-[#D0FF00]" />}>
      <Alert>{writeBlock ?? t("wallet.connectFirst")}</Alert>
      {!wallet.isConnected ? <Button onClick={() => wallet.connect()}>{t("wallet.connect")}</Button> : null}
    </Section>
  );

  const totalCommitted = (positions ?? []).reduce((sum, p) => sum + p.contributed, 0n);
  const totalRedeemable = (positions ?? []).reduce((sum, p) => sum + (p.downside?.atBookNet ?? 0n), 0n);
  const claimable = (positions ?? []).filter((p) => (p.refund > 0n && !p.refunded && p.covenant.status.state !== RAISING) || p.claimable > 0n).length;

  return (
    <div className="space-y-4">
      <Stats items={[
        { label: t("positions.count"), value: positions ? String(positions.length) : "—" },
        { label: t("positions.committed"), value: positions ? `${bnb(totalCommitted)} BNB` : "—" },
        { label: t("positions.atBook"), value: positions ? `${bnb(totalRedeemable)} BNB` : "—", tone: "primary" },
        { label: t("positions.toClaim"), value: positions ? String(claimable) : "—", tone: claimable ? "warning" : "default" },
      ]} />
      {error ? <Alert tone="danger">{t("errors.read")}</Alert> : null}
      {!positions && !error ? <Alert>{t("positions.loading")}</Alert> : null}
      {positions && positions.length === 0 ? <Alert>{t("positions.empty")}</Alert> : null}
      {list && list.total > list.items.length ? <p className="text-xs text-[#84888C]">{t("positions.scanned", undefined, { shown: list.items.length, total: list.total })}</p> : null}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {(positions ?? []).map((pos) => {
          const s = pos.covenant.status;
          const p = phase(s, now);
          const action = s.state !== RAISING && pos.refund > 0n && !pos.refunded ? t("positions.refundWaiting", undefined, { amount: bnb(pos.refund) })
            : pos.claimable > 0n ? t("positions.tokensWaiting", undefined, { amount: tokens(pos.claimable) })
            : s.state === RAISING && now >= Number(s.saleDeadline) ? t("positions.finalizeWaiting") : null;
          return (
            <Panel key={s.launcher}>
                <div className="flex min-w-0 items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{pos.covenant.terms?.name || short(s.launcher)}</div>
                    <div className="truncate text-xs text-[#84888C]">{pos.covenant.terms?.symbol ? `$${pos.covenant.terms.symbol}` : ""}</div>
                  </div>
                  <StatusBadge tone={p.tone}>{t(p.key)}</StatusBadge>
                </div>
                <Row label={t("position.committed")} value={`${bnb(pos.contributed)} BNB`} />
                {launched(s) ? <Row label={t("position.allocation")} value={tokens(pos.allocation)} /> : null}
                {pos.downside ? <Row label={t("position.tokens")} value={tokens(pos.downside.tokens)} /> : null}
                {pos.downside ? <Row label={t("position.atBook")} value={`${bnb(pos.downside.atBookNet)} BNB`} /> : null}
                {pos.downside ? <Row label={t("position.redeemNow")} value={`${bnb(pos.downside.redeemNow)} BNB`} hint={s.state === EXIT_ROUND ? t("vault.roundOpen", undefined, { end: utc(s.roundEnd) }) : s.state === WIND_DOWN ? t("position.redeemOpen") : t("position.redeemClosed")} /> : null}
                {action ? <Alert tone="warning">{action}</Alert> : null}
                <Button size="sm" variant="secondary" className="w-full" onClick={() => open(s.launcher)}>{t("actions.open")}</Button>
            </Panel>
          );
        })}
      </div>
    </div>
  );
}

// ─── Launch ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type Unit = "m" | "h" | "d";
type Dur = { v: string; u: Unit };
const UNIT_SECONDS: Record<Unit, number> = { m: 60, h: 3600, d: DAY };
type Draft = {
  name: string; symbol: string; meta: string; supply: string; sale: string; pool: string;
  tranches: { pct: string; mult: string }[];
  minRaise: string; cap: string; saleDuration: Dur; buyTax: string; sellTax: string; taxDuration: Dur;
  teamWallet: string; tapUsd: string; tapCap: string; cliff: Dur; unlockWindow: Dur; exitStreak: Dur; roundLength: Dur; cooldown: Dur;
  exitFee: string; heartbeat: Dur; agentId: string; relayer: string;
};
type FieldKey = keyof Draft;
type Floor = { minRaise: bigint; minSeed: bigint; floorUsd: bigint; priceUsd: bigint; graduation: boolean; marginBps: bigint };

const dur = (seconds: number): Dur => seconds > 0 && seconds % DAY === 0 ? { v: String(seconds / DAY), u: "d" } : seconds > 0 && seconds % 3600 === 0 ? { v: String(seconds / 3600), u: "h" } : { v: String(seconds / 60), u: "m" };
const seconds = (d: Dur) => { const n = Number(d.v); return d.v.trim() !== "" && Number.isFinite(n) && n >= 0 ? Math.round(n * UNIT_SECONDS[d.u]) : NaN; };
/** "1.5" (percent) to 150 bps, or NaN when it is not a percentage with at most two decimals. */
const bpsOf = (text: string) => (/^\d{1,5}(\.\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text.trim()) * 100) : NaN);
const multipleOf = (text: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text.trim()) * 100) : NaN);
const weiOf = (text: string) => { try { return /^\d+(\.\d{0,18})?$/.test(text.trim()) ? parseTokenAmount(text.trim(), 18) : null; } catch { return null; } };

/** Appendix A defaults (CovenantProfiles.defaultTerms), with the demo column's timers on a short-timer profile. */
function defaultDraft(profile: Profile | null, team: string): Draft {
  const demo = !!profile && profile.minSaleDuration < 3600;
  return {
    name: "", symbol: "", meta: "", supply: "1000000000", sale: "60", pool: "15",
    tranches: [{ pct: "5", mult: "2" }, { pct: "10", mult: "4" }, { pct: "10", mult: "8" }],
    minRaise: demo ? "" : "200", cap: demo ? "" : "500",
    saleDuration: demo ? dur(120) : dur(4 * DAY), buyTax: "1", sellTax: "1", taxDuration: dur(36_500 * DAY),
    teamWallet: team, tapUsd: "30000", tapCap: "4",
    cliff: demo ? { v: "0", u: "m" } : dur(180 * DAY), unlockWindow: demo ? dur(120) : dur(30 * DAY),
    exitStreak: demo ? dur(180) : dur(3 * DAY), roundLength: demo ? dur(300) : dur(7 * DAY), cooldown: demo ? dur(120) : dur(14 * DAY),
    exitFee: "1", heartbeat: demo ? dur(600) : dur(45 * DAY), agentId: "0", relayer: "",
  };
}

/** The draft as on-chain Terms plus every bound it breaks (CovenantTermsLib and the factory profile), by field. */
function evaluate(d: Draft, profile: Profile | null, t: Translate) {
  const issues: Partial<Record<FieldKey, string>> = {};
  const nameLen = stringToBytes(d.name.trim()).length;
  const symLen = stringToBytes(d.symbol.trim()).length;
  if (!nameLen || nameLen > B.maxName) issues.name = t("form.issue.name");
  if (!symLen || symLen > B.maxSymbol) issues.symbol = t("form.issue.symbol");
  if (stringToBytes(d.meta).length > B.maxMeta) issues.meta = t("form.issue.meta");
  const supply = /^\d{1,13}$/.test(d.supply.trim()) ? Number(d.supply.trim()) : NaN;
  if (!(supply >= B.minSupply && supply <= B.maxSupply)) issues.supply = t("form.issue.supply");
  const sale = bpsOf(d.sale), pool = bpsOf(d.pool);
  const team = 10_000 - sale - pool;
  if (!(sale >= B.minSale && sale <= 10_000)) issues.sale = t("form.issue.sale");
  if (!(pool >= B.minPool && pool <= sale)) issues.pool = t("form.issue.pool");
  else if (!(team >= 0 && team <= B.maxTeam)) issues.pool = t("form.issue.team");
  const trancheBps = d.tranches.map((x) => bpsOf(x.pct));
  const trancheMultiple = d.tranches.map((x) => multipleOf(x.mult));
  const sum = trancheBps.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  if (d.tranches.length > B.maxTranches || trancheBps.some((b) => !(b > 0)) || trancheMultiple.some((m) => !(m > 100 && m <= B.maxMultiple))) issues.tranches = t("form.issue.tranche");
  else if (team > 0 && d.tranches.length === 0) issues.tranches = t("form.issue.trancheNone");
  else if (Number.isFinite(team) && sum !== team) issues.tranches = t("form.issue.trancheSum", undefined, { sum: pct(sum), team: pct(Math.max(0, team)) });
  const minRaise = weiOf(d.minRaise), cap = weiOf(d.cap);
  if (minRaise === null || minRaise === 0n) issues.minRaise = t("form.issue.minRaise");
  if (cap === null || minRaise === null || cap < minRaise || cap > BigInt(B.maxCapBnb) * WAD) issues.cap = t("form.issue.cap", undefined, { max: String(B.maxCapBnb) });
  const p = profile;
  const saleDuration = seconds(d.saleDuration);
  if (!p || !(saleDuration >= p.minSaleDuration && saleDuration <= p.maxSaleDuration)) issues.saleDuration = p ? t("form.issue.range", undefined, { min: span(p.minSaleDuration, t), max: span(p.maxSaleDuration, t) }) : t("form.issue.profile");
  const buy = bpsOf(d.buyTax), sell = bpsOf(d.sellTax);
  if (!(buy >= 0 && buy <= B.maxTax)) issues.buyTax = t("form.issue.tax");
  if (!(sell >= 0 && sell <= B.maxTax)) issues.sellTax = t("form.issue.tax");
  else if (Math.max(buy, sell) < B.minHigherTax) issues.sellTax = t("form.issue.taxMin");
  const taxDuration = seconds(d.taxDuration);
  const minTax = Math.max(B.minTaxDuration, p?.antiFarmerDuration ?? 0);
  if (!(taxDuration >= minTax && taxDuration <= B.maxTaxDuration)) issues.taxDuration = t("form.issue.range", undefined, { min: span(minTax, t), max: span(B.maxTaxDuration, t) });
  const teamWallet = d.teamWallet.trim();
  if (!isAddress(teamWallet, { strict: false }) || ZERO.test(teamWallet)) issues.teamWallet = t("form.issue.address");
  const relayer = d.relayer.trim();
  if (relayer && (!isAddress(relayer, { strict: false }) || ZERO.test(relayer))) issues.relayer = t("form.issue.address");
  else if (relayer && relayer.toLowerCase() === teamWallet.toLowerCase()) issues.relayer = t("form.issue.relayerTeam");
  const tapUsd = /^\d{1,10}$/.test(d.tapUsd.trim()) ? Number(d.tapUsd.trim()) : NaN;
  if (!(tapUsd >= 0 && tapUsd <= B.maxTapUsd)) issues.tapUsd = t("form.issue.tapUsd");
  const tapCap = bpsOf(d.tapCap);
  if (!(tapCap >= 0 && tapCap <= B.maxTapCap)) issues.tapCap = t("form.issue.tapCap");
  const cliff = seconds(d.cliff), unlockWindow = seconds(d.unlockWindow);
  if (!p || !(cliff >= 0 && cliff <= p.maxCliff)) issues.cliff = p ? t("form.issue.max", undefined, { max: span(p.maxCliff, t) }) : t("form.issue.profile");
  if (!p || !(unlockWindow >= p.minUnlockWindow && unlockWindow <= B.maxUnlockWindow)) issues.unlockWindow = p ? t("form.issue.range", undefined, { min: span(p.minUnlockWindow, t), max: span(B.maxUnlockWindow, t) }) : t("form.issue.profile");
  const exitStreak = seconds(d.exitStreak), roundLength = seconds(d.roundLength), cooldown = seconds(d.cooldown);
  if (!p || !(exitStreak >= p.minExitStreak && exitStreak <= p.maxExitStreak)) issues.exitStreak = p ? t("form.issue.range", undefined, { min: span(p.minExitStreak, t), max: span(p.maxExitStreak, t) }) : t("form.issue.profile");
  if (!p || !(roundLength >= p.minRoundLength && roundLength <= B.maxRound)) issues.roundLength = p ? t("form.issue.range", undefined, { min: span(p.minRoundLength, t), max: span(B.maxRound, t) }) : t("form.issue.profile");
  if (!p || !(cooldown >= p.minCooldown && cooldown <= B.maxCooldown)) issues.cooldown = p ? t("form.issue.range", undefined, { min: span(p.minCooldown, t), max: span(B.maxCooldown, t) }) : t("form.issue.profile");
  const exitFee = bpsOf(d.exitFee);
  if (!(exitFee >= 0 && exitFee <= B.maxExitFee)) issues.exitFee = t("form.issue.exitFee");
  const heartbeat = seconds(d.heartbeat);
  if (!p || !(heartbeat >= p.minHeartbeat && heartbeat <= p.maxHeartbeat)) issues.heartbeat = p ? t("form.issue.range", undefined, { min: span(p.minHeartbeat, t), max: span(p.maxHeartbeat, t) }) : t("form.issue.profile");
  const agentId = /^\d{1,30}$/.test(d.agentId.trim()) ? BigInt(d.agentId.trim()) : null;
  if (agentId === null) issues.agentId = t("form.issue.agentId");

  const ok = Object.keys(issues).length === 0;
  const terms: Terms | null = ok ? {
    name: d.name.trim(), symbol: d.symbol.trim(), meta: d.meta, salt: CHECK_SALT, totalSupply: BigInt(supply) * WAD, saleBps: sale, poolBps: pool,
    trancheBps, trancheMultiple, minRaise: minRaise!, cap: cap!, saleDuration, buyTaxBps: buy, sellTaxBps: sell, taxDuration,
    teamWallet: getAddress(teamWallet), tapUsdPer30d: BigInt(tapUsd) * WAD, tapCapBps: tapCap, cliff, unlockWindow, exitStreak, roundLength, cooldown,
    exitFeeBps: exitFee, heartbeat, agentId: agentId!, reportRelayer: relayer ? getAddress(relayer) : ZERO_ADDRESS,
  } : null;
  return { issues, terms, split: { sale, pool, team } };
}

const FIELD_LABELS: Record<FieldKey, string> = {
  name: "form.name", symbol: "form.symbol", meta: "form.meta", supply: "form.supply", sale: "form.sale", pool: "form.pool", tranches: "form.tranches",
  minRaise: "form.minRaise", cap: "form.cap", saleDuration: "form.saleDuration", buyTax: "form.buyTax", sellTax: "form.sellTax", taxDuration: "form.taxDuration",
  teamWallet: "form.teamWallet", tapUsd: "form.tapUsd", tapCap: "form.tapCap", cliff: "form.cliff", unlockWindow: "form.unlockWindow", exitStreak: "form.exitStreak",
  roundLength: "form.roundLength", cooldown: "form.cooldown", exitFee: "form.exitFee", heartbeat: "form.heartbeat", agentId: "form.agentId", relayer: "form.relayer",
};

const STEP_FIELDS: FieldKey[][] = [
  ["name", "symbol", "meta", "supply", "sale", "pool", "tranches"],
  ["minRaise", "cap", "saleDuration", "buyTax", "sellTax", "taxDuration"],
  ["teamWallet", "tapUsd", "tapCap", "cliff", "unlockWindow", "exitStreak", "roundLength", "cooldown", "exitFee", "heartbeat", "agentId", "relayer"],
];

function DurationInput({ value, onChange, t }: { value: Dur; onChange: (d: Dur) => void; t: Translate }) {
  return (
    <div className="flex min-w-0 gap-2">
      <Input className="min-w-0 flex-1" inputMode="decimal" value={value.v} onChange={(e) => onChange({ ...value, v: e.target.value })} />
      <select aria-label={t("form.unit")} className="h-10 shrink-0 rounded-[6px] border border-[#303236] bg-black px-2 text-sm text-white" value={value.u} onChange={(e) => onChange({ ...value, u: e.target.value as Unit })}>
        <option value="m">{t("form.unitMinutes")}</option>
        <option value="h">{t("form.unitHours")}</option>
        <option value="d">{t("form.unitDays")}</option>
      </select>
    </div>
  );
}

function Launch({ ctx }: { ctx: Ctx }) {
  const { sdk, t, factory, run, tx, fail, writeBlock, refresh, open } = ctx;
  const wallet = sdk.wallet;
  const profile = factory?.profile ?? null;
  const [draft, setDraft] = useState<Draft>(() => defaultDraft(profile, wallet.address ?? ""));
  const [touched, setTouched] = useState<Partial<Record<FieldKey, boolean>>>({});
  const [step, setStep] = useState(0);
  const [floor, setFloor] = useState<Floor | null>(null);
  const [verdict, setVerdict] = useState<{ key: string; ok: boolean; reason: string | null } | null>(null);
  const [agentOwner, setAgentOwner] = useState<Hex | null | "none">(null);
  const [mine, setMine] = useState<{ state: "idle" | "mining" | "found" | "error"; tries: number; salt?: Hex; token?: Hex }>({ state: "idle", tries: 0 });
  const [created, setCreated] = useState<Hex | null>(null);
  const mining = useRef(0);
  const seeded = useRef(false);

  // Profile defaults once the factory is read; the team wallet defaults to the connected wallet.
  useEffect(() => {
    if (!profile || seeded.current) return;
    seeded.current = true;
    setDraft((d) => {
      const fresh = defaultDraft(profile, d.teamWallet || wallet.address || "");
      return { ...fresh, name: d.name, symbol: d.symbol, meta: d.meta };
    });
  }, [profile, wallet.address]);

  useEffect(() => () => { mining.current += 1; }, []);

  const { issues, terms, split } = useMemo(() => evaluate(draft, profile, t), [draft, profile, t]);
  const set = <K extends FieldKey>(key: K, value: Draft[K]) => { setDraft((d) => ({ ...d, [key]: value })); setTouched((x) => ({ ...x, [key]: true })); };
  const issueOf = (key: FieldKey) => (touched[key] || step === 3 ? issues[key] ?? null : null);
  const touchedRef = useRef(touched);
  touchedRef.current = touched;
  const termsRef = useRef(terms);
  termsRef.current = terms;
  const tRef = useRef(t);
  tRef.current = t;

  // Flap's floor for this split, through the factory (minRaiseFor); fills an untouched minimum and cap.
  const supplyText = draft.supply.trim();
  const saleBps = split.sale;
  const poolBps = split.pool;
  useEffect(() => {
    let live = true;
    const supply = /^\d{1,13}$/.test(supplyText) ? BigInt(supplyText) * WAD : 0n;
    if (!supply || !(saleBps > 0) || !(poolBps > 0)) { setFloor(null); return; }
    const timer = setTimeout(() => {
      void sdk.readContract<readonly [bigint, bigint, bigint, bigint, boolean, bigint]>({ address: LAUNCHER_FACTORY, abi: launcherFactoryAbi, functionName: "minRaiseFor", args: [supply, saleBps, poolBps] })
        .then(([minRaise, minSeed, floorUsd, priceUsd, graduation, marginBps]) => {
          if (!live) return;
          setFloor({ minRaise, minSeed, floorUsd, priceUsd, graduation, marginBps });
          setDraft((d) => {
            if (touchedRef.current.minRaise || touchedRef.current.cap) return d;
            const need = ceilTo(minRaise, 10n ** 16n);
            const current = weiOf(d.minRaise);
            if (current !== null && current >= need) return d;
            // Production keeps Appendix A's 2:5 ratio of minimum to cap; a demo draft starts at twice the floor.
            const cap = d.minRaise === "" ? need * 2n : (need * 5n) / 2n;
            return { ...d, minRaise: formatTokenAmount(need, 18, 2), cap: formatTokenAmount(cap, 18, 2) };
          });
        })
        .catch(() => { if (live) setFloor(null); });
    }, 500);
    return () => { live = false; clearTimeout(timer); };
  }, [poolBps, saleBps, sdk, supplyText]);

  // The factory's own verdict (checkTerms): Flap's name screen, the live floor and the agent's owner.
  const termsKey = terms ? JSON.stringify(terms, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) : "";
  useEffect(() => {
    let live = true;
    setVerdict(null);
    const current = termsRef.current;
    if (!termsKey || !current) return;
    const timer = setTimeout(() => {
      sdk.readContract({ address: LAUNCHER_FACTORY, abi: launcherFactoryAbi, functionName: "checkTerms", args: [current] })
        .then(() => { if (live) setVerdict({ key: termsKey, ok: true, reason: null }); })
        .catch((e: unknown) => { if (live) setVerdict({ key: termsKey, ok: false, reason: covenantReason(e, tRef.current) ?? tRef.current("form.checkUnavailable") }); });
    }, 600);
    return () => { live = false; clearTimeout(timer); };
  }, [sdk, termsKey]);

  // The ERC-8004 agent's owner: the factory requires it to be the team wallet.
  useEffect(() => {
    let live = true;
    setAgentOwner(null);
    const id = /^\d{1,30}$/.test(draft.agentId.trim()) ? BigInt(draft.agentId.trim()) : 0n;
    if (id === 0n) return;
    const timer = setTimeout(() => {
      sdk.readContract<Hex>({ address: IDENTITY_REGISTRY, abi: identityAbi, functionName: "ownerOf", args: [id] })
        .then((o) => { if (live) setAgentOwner(o); }).catch(() => { if (live) setAgentOwner("none"); });
    }, 400);
    return () => { live = false; clearTimeout(timer); };
  }, [draft.agentId, sdk]);

  // The token address depends only on the Portal, Flap's implementation and the salt, not on the terms.
  const minedFor = mine.state === "found" && !!mine.salt;
  async function startMining() {
    const id = ++mining.current;
    setMine({ state: "mining", tries: 0 });
    try {
      // The implementation must be live on this chain, or every predicted address is wrong.
      await sdk.readContract<bigint>({ address: TAX_TOKEN_IMPL, abi: taxTokenAbi, functionName: "totalSupply", args: [] });
    } catch {
      if (id === mining.current) setMine({ state: "error", tries: 0 });
      return;
    }
    const found = await mineSalt(PORTAL, TAX_TOKEN_IMPL, () => id !== mining.current, (tries) => { if (id === mining.current) setMine({ state: "mining", tries }); });
    if (found && id === mining.current) setMine({ state: "found", tries: found.tries, salt: found.salt as Hex, token: found.token as Hex });
  }

  async function create() {
    if (!terms || !minedFor || !mine.salt) return;
    const fee = factory?.saltFee ?? null;
    if (fee === null) { fail("create", t("errors.saltFee")); return; }
    if (fee > PORTAL_MAX_VALUE_WEI) { fail("create", t("errors.saltFeeCap")); return; }
    const param = launcherFactoryAbi.find((x) => x.name === "checkTerms")!.inputs[0] as AbiParameter;
    const data = encodeAbiParameters([param], [{ ...terms, salt: mine.salt }]);
    const receipt = await run("create", async () => ({ address: PORTAL, abi: portalAbi, functionName: "newLauncher", args: [LAUNCHER_FACTORY, data], value: fee }), t("messages.created"));
    if (!receipt) return;
    // The salt is now locked to the new launcher: a second covenant needs a new one.
    setMine({ state: "idle", tries: 0 });
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== LAUNCHER_FACTORY.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: createdEventAbi, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
        if (ev.eventName === "CovenantCreated") { setCreated(ev.args.launcher); break; }
      } catch { /* another event */ }
    }
    refresh();
  }

  const steps = [t("form.step1"), t("form.step2"), t("form.step3"), t("form.step4")];
  const stepIssues = (k: number) => (STEP_FIELDS[k] ?? []).filter((f) => issues[f]);
  const verdictFresh = verdict && verdict.key === termsKey ? verdict : null;
  const agentId = /^\d{1,30}$/.test(draft.agentId.trim()) ? BigInt(draft.agentId.trim()) : 0n;
  const agentMismatch = agentId > 0n && agentOwner && agentOwner !== "none" && agentOwner.toLowerCase() !== draft.teamWallet.trim().toLowerCase();

  if (created) return (
    <Section title={t("form.createdTitle")} icon={<Rocket className="h-4 w-4 text-[#D0FF00]" />}>
      <Alert tone="success">{t("form.createdBody")}</Alert>
      <AddressLine label={t("contracts.launcher")} address={created} />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => open(created)}>{t("actions.open")}</Button>
        <Button variant="outline" onClick={() => { setCreated(null); setStep(0); setMine({ state: "idle", tries: 0 }); setDraft((d) => ({ ...d, name: "", symbol: "" })); setTouched({}); }}>{t("form.another")}</Button>
      </div>
    </Section>
  );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {steps.map((label, i) => (
          <button key={label} type="button" onClick={() => setStep(i)}
            className={`min-w-0 rounded-[8px] border px-3 py-2 text-left text-xs ${step === i ? "border-[#D0FF00]/70 bg-[#101400] text-[#D0FF00]" : "border-[#303236] bg-black text-[#D4D4D4]"}`}>
            <div className="font-semibold uppercase">{t("form.stepN", undefined, { n: i + 1 })}</div>
            <div className="truncate">{label}</div>
            {i < 3 && stepIssues(i).length && (step > i || Object.keys(touched).some((k) => (STEP_FIELDS[i] ?? []).includes(k as FieldKey))) ? <div className="text-[#FF8A91]">{t("form.toFix", undefined, { n: stepIssues(i).length })}</div> : null}
          </button>
        ))}
      </div>

      {step === 0 ? (
        <Section title={t("form.step1")} icon={<Rocket className="h-4 w-4 text-[#D0FF00]" />}>
          <p className="text-sm leading-6 text-[#D4D4D4]">{t("form.intro")}</p>
          <CommissionPanel ctx={ctx} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("form.name")} issue={issueOf("name")} hint={t("form.nameHint")}><Input value={draft.name} onChange={(e) => set("name", e.target.value)} /></Field>
            <Field label={t("form.symbol")} issue={issueOf("symbol")} hint={t("form.symbolHint")}><Input value={draft.symbol} onChange={(e) => set("symbol", e.target.value.toUpperCase())} /></Field>
            <Field label={t("form.meta")} issue={issueOf("meta")} hint={t("form.metaHint")}><Input value={draft.meta} onChange={(e) => set("meta", e.target.value)} /></Field>
            <Field label={t("form.supply")} issue={issueOf("supply")} hint={t("form.supplyHint")}><Input inputMode="numeric" value={draft.supply} onChange={(e) => set("supply", e.target.value)} /></Field>
            <Field label={t("form.sale")} issue={issueOf("sale")} hint={t("form.saleHint")}><Input inputMode="decimal" value={draft.sale} onChange={(e) => set("sale", e.target.value)} /></Field>
            <Field label={t("form.pool")} issue={issueOf("pool")} hint={t("form.poolHint")}><Input inputMode="decimal" value={draft.pool} onChange={(e) => set("pool", e.target.value)} /></Field>
          </div>
          <Row label={t("form.team")} value={Number.isFinite(split.team) ? pct(Math.max(0, split.team)) : "—"} hint={t("form.teamHint")} />
          <div className="space-y-2">
            <div className="text-xs font-semibold uppercase text-[#84888C]">{t("form.tranches")}</div>
            {draft.tranches.map((tr, i) => (
              <div key={i} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
                <Field label={t("form.trancheShare", undefined, { n: i + 1 })}><Input inputMode="decimal" value={tr.pct} onChange={(e) => set("tranches", draft.tranches.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))} /></Field>
                <Field label={t("form.trancheMultiple")}><Input inputMode="decimal" value={tr.mult} onChange={(e) => set("tranches", draft.tranches.map((x, j) => (j === i ? { ...x, mult: e.target.value } : x)))} /></Field>
                <Button size="sm" variant="ghost" aria-label={t("form.removeTranche")} onClick={() => set("tranches", draft.tranches.filter((_, j) => j !== i))}>{t("form.remove")}</Button>
              </div>
            ))}
            {issueOf("tranches") ? <p className="text-xs text-[#FF8A91]">{issueOf("tranches")}</p> : <p className="text-xs text-[#84888C]">{t("form.tranchesHint")}</p>}
            {draft.tranches.length < B.maxTranches ? <Button size="sm" variant="outline" onClick={() => set("tranches", [...draft.tranches, { pct: "", mult: "" }])}>{t("form.addTranche")}</Button> : null}
          </div>
        </Section>
      ) : null}

      {step === 1 ? (
        <Section title={t("form.step2")} icon={<Rocket className="h-4 w-4 text-[#D0FF00]" />}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("form.minRaise")} issue={issueOf("minRaise")} hint={t("form.minRaiseHint")}><Input inputMode="decimal" value={draft.minRaise} onChange={(e) => set("minRaise", e.target.value)} /></Field>
            <Field label={t("form.cap")} issue={issueOf("cap")} hint={t("form.capHint")}><Input inputMode="decimal" value={draft.cap} onChange={(e) => set("cap", e.target.value)} /></Field>
          </div>
          {floor ? (
            <div className="space-y-2 rounded-[10px] border border-white/10 bg-white/[0.03] p-3">
              <p className="text-sm leading-6 text-[#D4D4D4]">{t(floor.graduation ? "form.floorGraduation" : "form.floorCreation", undefined, { min: bnb(ceilTo(floor.minRaise, 10n ** 14n)), seed: bnb(floor.minSeed), usd: usd(floor.floorUsd), price: usd(floor.priceUsd), margin: pct(Number(floor.marginBps) - 10_000) })}</p>
              <p className="text-xs leading-5 text-[#84888C]">{t("form.floorSplit")}</p>
              <Button size="sm" variant="outline" onClick={() => { const need = ceilTo(floor.minRaise, 10n ** 16n); set("minRaise", formatTokenAmount(need, 18, 2)); const cap = weiOf(draft.cap); if (cap === null || cap < need) set("cap", formatTokenAmount(need * 2n, 18, 2)); }}>{t("form.useMinimum")}</Button>
            </div>
          ) : <p className="text-xs text-[#84888C]">{t("form.floorUnavailable")}</p>}
          <Field label={t("form.saleDuration")} issue={issueOf("saleDuration")} hint={profile ? t("form.rangeHint", undefined, { min: span(profile.minSaleDuration, t), max: span(profile.maxSaleDuration, t) }) : undefined}>
            <DurationInput t={t} value={draft.saleDuration} onChange={(v) => set("saleDuration", v)} />
          </Field>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("form.buyTax")} issue={issueOf("buyTax")} hint={t("form.taxHint")}><Input inputMode="decimal" value={draft.buyTax} onChange={(e) => set("buyTax", e.target.value)} /></Field>
            <Field label={t("form.sellTax")} issue={issueOf("sellTax")} hint={t("form.taxHint")}><Input inputMode="decimal" value={draft.sellTax} onChange={(e) => set("sellTax", e.target.value)} /></Field>
          </div>
          <Field label={t("form.taxDuration")} issue={issueOf("taxDuration")} hint={t("form.taxDurationHint")}>
            <DurationInput t={t} value={draft.taxDuration} onChange={(v) => set("taxDuration", v)} />
          </Field>
          <p className="text-xs leading-5 text-[#84888C]">{t("commission.formNote")}</p>
        </Section>
      ) : null}

      {step === 2 ? (
        <Section title={t("form.step3")} icon={<ShieldCheck className="h-4 w-4 text-[#D0FF00]" />}>
          <Field label={t("form.teamWallet")} issue={issueOf("teamWallet")} hint={t("form.teamWalletHint")}>
            <div className="flex min-w-0 gap-2">
              <Input className="min-w-0 flex-1 font-mono" value={draft.teamWallet} onChange={(e) => set("teamWallet", e.target.value.trim())} />
              {wallet.address ? <Button size="sm" variant="outline" className="h-10 shrink-0" onClick={() => set("teamWallet", wallet.address!)}>{t("form.useMine")}</Button> : null}
            </div>
          </Field>
          <div className="text-xs font-semibold uppercase text-[#D0FF00]">{t("rules.r1.title")}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("form.tapUsd")} issue={issueOf("tapUsd")} hint={t("form.tapUsdHint")}><Input inputMode="numeric" value={draft.tapUsd} onChange={(e) => set("tapUsd", e.target.value)} /></Field>
            <Field label={t("form.tapCap")} issue={issueOf("tapCap")} hint={t("form.tapCapHint")}><Input inputMode="decimal" value={draft.tapCap} onChange={(e) => set("tapCap", e.target.value)} /></Field>
          </div>
          <div className="text-xs font-semibold uppercase text-[#D0FF00]">{t("rules.r2.title")}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("form.cliff")} issue={issueOf("cliff")} hint={profile ? t("form.maxHint", undefined, { max: span(profile.maxCliff, t) }) : undefined}><DurationInput t={t} value={draft.cliff} onChange={(v) => set("cliff", v)} /></Field>
            <Field label={t("form.unlockWindow")} issue={issueOf("unlockWindow")} hint={profile ? t("form.minHint", undefined, { min: span(profile.minUnlockWindow, t) }) : undefined}><DurationInput t={t} value={draft.unlockWindow} onChange={(v) => set("unlockWindow", v)} /></Field>
          </div>
          <div className="text-xs font-semibold uppercase text-[#D0FF00]">{t("rules.r3.title")}</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("form.exitStreak")} issue={issueOf("exitStreak")} hint={profile ? t("form.rangeHint", undefined, { min: span(profile.minExitStreak, t), max: span(profile.maxExitStreak, t) }) : undefined}><DurationInput t={t} value={draft.exitStreak} onChange={(v) => set("exitStreak", v)} /></Field>
            <Field label={t("form.roundLength")} issue={issueOf("roundLength")} hint={profile ? t("form.minHint", undefined, { min: span(profile.minRoundLength, t) }) : undefined}><DurationInput t={t} value={draft.roundLength} onChange={(v) => set("roundLength", v)} /></Field>
            <Field label={t("form.cooldown")} issue={issueOf("cooldown")} hint={profile ? t("form.minHint", undefined, { min: span(profile.minCooldown, t) }) : undefined}><DurationInput t={t} value={draft.cooldown} onChange={(v) => set("cooldown", v)} /></Field>
            <Field label={t("form.exitFee")} issue={issueOf("exitFee")} hint={t("form.exitFeeHint")}><Input inputMode="decimal" value={draft.exitFee} onChange={(e) => set("exitFee", e.target.value)} /></Field>
          </div>
          <div className="text-xs font-semibold uppercase text-[#D0FF00]">{t("rules.r4.title")}</div>
          <Field label={t("form.heartbeat")} issue={issueOf("heartbeat")} hint={profile ? t("form.rangeHint", undefined, { min: span(profile.minHeartbeat, t), max: span(profile.maxHeartbeat, t) }) : undefined}><DurationInput t={t} value={draft.heartbeat} onChange={(v) => set("heartbeat", v)} /></Field>
          <div className="text-xs font-semibold uppercase text-[#2EDEDB]">{t("form.agentTitle")}</div>
          <Field label={t("form.agentId")} issue={issueOf("agentId") ?? (agentMismatch ? t("form.agentNotTeam") : agentOwner === "none" ? t("form.agentMissing") : null)} hint={t("form.agentHint")}>
            <Input inputMode="numeric" value={draft.agentId} onChange={(e) => set("agentId", e.target.value)} />
          </Field>
          {agentId > 0n && agentOwner && agentOwner !== "none" ? <AddressLine label={t("agent.owner")} address={agentOwner} /> : null}
          <div className="text-xs font-semibold uppercase text-[#D0FF00]">{t("rules.r5.title")}</div>
          <Field label={t("form.relayer")} issue={issueOf("relayer")} hint={t("form.relayerHint")}><Input className="font-mono" value={draft.relayer} onChange={(e) => set("relayer", e.target.value.trim())} /></Field>
        </Section>
      ) : null}

      {step === 3 ? (
        <Section title={t("form.step4")} icon={<Rocket className="h-4 w-4 text-[#D0FF00]" />}>
          {!terms ? <Alert tone="danger">{t("form.fixFirst", undefined, { n: Object.keys(issues).length })}</Alert> : null}
          {!terms ? (
            <div className="space-y-1">
              {(Object.entries(issues) as [FieldKey, string][]).map(([k, v]) => <p key={k} className="text-xs text-[#FF8A91]">{t(FIELD_LABELS[k])}: {v}</p>)}
            </div>
          ) : (
            <>
              <TermsPanel ctx={ctx} terms={terms} />
              {verdictFresh ? (verdictFresh.ok ? <Alert tone="success">{t("form.checkOk")}</Alert> : <Alert tone="danger">{t("form.checkRefused", undefined, { reason: verdictFresh.reason ?? "" })}</Alert>) : <Alert>{t("form.checking")}</Alert>}
            </>
          )}
          <CommissionPanel ctx={ctx} />
          <p className="text-xs leading-5 text-[#84888C]">{t("form.immutable")}</p>
          <p className="text-xs leading-5 text-[#84888C]">{t("guardian.short")}</p>
          <div className="space-y-2 rounded-[10px] border border-white/10 bg-white/[0.03] p-3">
            <div className="text-xs font-semibold uppercase text-[#84888C]">{t("form.tokenAddress")}</div>
            {minedFor && mine.token ? (
              <p className="break-all font-mono text-sm text-white">{mine.token.slice(0, -4)}<span className="text-[#D0FF00]">{mine.token.slice(-4)}</span></p>
            ) : null}
            <p className="text-xs leading-5 text-[#84888C]">
              {mine.state === "mining" ? t("form.mining", undefined, { tries: grouped(mine.tries) }) : minedFor ? t("form.mined", undefined, { tries: grouped(mine.tries) }) : mine.state === "error" ? t("form.mineError") : t("form.mineHint")}
            </p>
            <Button size="sm" variant="outline" disabled={mine.state === "mining"} onClick={() => void startMining()}>{minedFor ? t("form.mineAgain") : t("form.mine")}</Button>
          </div>
          <Row label={t("form.fee")} value={factory?.saltFee !== null && factory?.saltFee !== undefined ? `${bnb(factory.saltFee)} BNB` : "—"} hint={t("form.feeHint")} />
          {factory?.paired === false ? <Alert tone="danger">{t("errors.notPaired")}</Alert> : null}
          {writeBlock ? <Alert>{writeBlock}</Alert> : null}
          <Button size="lg" className="w-full sm:w-auto" disabled={!terms || !verdictFresh?.ok || !minedFor || !!writeBlock || tx.busy !== null || factory?.paired === false} loading={tx.busy === "create"} onClick={() => void create()}>
            {!terms ? t("form.fixToCreate") : !verdictFresh?.ok ? t("form.waitCheck") : !minedFor ? t("form.mineToCreate") : t("actions.create")}
          </Button>
          <Notice tx={tx} id="create" />
        </Section>
      ) : null}

      <div className="flex justify-between gap-2">
        <Button variant="outline" disabled={step === 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>{t("form.back")}</Button>
        {step < 3 ? <Button onClick={() => { setTouched((x) => ({ ...x, ...Object.fromEntries((STEP_FIELDS[step] ?? []).map((f) => [f, true])) })); setStep((s) => Math.min(3, s + 1)); }}>{t("form.next")}</Button> : null}
      </div>
    </div>
  );
}

// ─── How it works ───────────────────────────────────────────────────────────────────────────────────────────────────

function Rules({ ctx }: { ctx: Ctx }) {
  const { t, factory } = ctx;
  const p = factory?.profile ?? null;
  const rules = [
    { title: "rules.r1.title", body: "rules.r1.body", icon: <Landmark className="h-4 w-4 text-[#D0FF00]" /> },
    { title: "rules.r2.title", body: "rules.r2.body", icon: <ShieldCheck className="h-4 w-4 text-[#D0FF00]" /> },
    { title: "rules.r3.title", body: "rules.r3.body", icon: <Wallet className="h-4 w-4 text-[#D0FF00]" /> },
    { title: "rules.r4.title", body: "rules.r4.body", icon: <Landmark className="h-4 w-4 text-[#D0FF00]" /> },
    { title: "rules.r5.title", body: "rules.r5.body", icon: <BookOpen className="h-4 w-4 text-[#D0FF00]" /> },
  ];
  return (
    <div className="space-y-4">
      <Section title={t("how.title")} icon={<Compass className="h-4 w-4 text-[#D0FF00]" />}>
        <p className="text-sm leading-6 text-[#D4D4D4]">{t("how.intro")}</p>
        <p className="text-sm leading-6 text-[#D4D4D4]">{t("how.raise")}</p>
        <p className="text-sm leading-6 text-[#D4D4D4]">{t("how.finalize")}</p>
      </Section>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {rules.map((r, i) => (
          <Section key={r.title} title={t("rules.numbered", undefined, { n: i + 1, title: t(r.title) })} icon={r.icon}>
            <p className="text-sm leading-6 text-[#D4D4D4]">{t(r.body)}</p>
          </Section>
        ))}
      </div>
      <Section title={t("commission.title")} icon={<Landmark className="h-4 w-4 text-[#D0FF00]" />}>
        <CommissionPanel ctx={ctx} />
      </Section>
      <Section title={t("how.agentsTitle")} icon={<Bot className="h-4 w-4 text-[#2EDEDB]" />}>
        <p className="text-sm leading-6 text-[#D4D4D4]">{t("how.agents")}</p>
      </Section>
      <Section title={t("how.boundsTitle")} icon={<ShieldCheck className="h-4 w-4 text-[#D0FF00]" />}>
        {p ? (
          <>
            <Row label={t("how.boundSale")} value={t("how.range", undefined, { min: span(p.minSaleDuration, t), max: span(p.maxSaleDuration, t) })} />
            <Row label={t("how.boundStreak")} value={t("how.range", undefined, { min: span(p.minExitStreak, t), max: span(p.maxExitStreak, t) })} />
            <Row label={t("how.boundRound")} value={t("how.atLeast", undefined, { min: span(p.minRoundLength, t) })} />
            <Row label={t("how.boundHeartbeat")} value={t("how.range", undefined, { min: span(p.minHeartbeat, t), max: span(p.maxHeartbeat, t) })} />
            <Row label={t("how.boundUnlock")} value={t("how.atLeast", undefined, { min: span(p.minUnlockWindow, t) })} hint={t("how.maxCliff", undefined, { max: span(p.maxCliff, t) })} />
            <Row label={t("how.boundFloor")} value={p.requireGraduation ? t("how.floorGraduation") : t("how.floorCreation")} />
            <Row label={t("how.boundRetry")} value={span(p.launchRetryWindow, t)} />
          </>
        ) : <Alert>{t("how.boundsLoading")}</Alert>}
        <Row label={t("how.boundFixed")} value={t("how.boundFixedValue")} />
      </Section>
      <Section title={t("guardian.title")} icon={<ShieldCheck className="h-4 w-4 text-[#FFD166]" />}>
        <p className="text-sm leading-6 text-[#D4D4D4]">{t("guardian.body")}</p>
      </Section>
    </div>
  );
}
