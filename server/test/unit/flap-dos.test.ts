/**
 * Flap's OOG/DoS check (1 Dec 2026), the server's side of D-3: a vault the team made an operator of its own ERC-8004
 * agent has every outcome record refused by the registry. The issuer info flags it and counts the refused records,
 * which the vault keeps as OutcomeRecorded events with ok = false.
 */
import { describe, expect, it } from 'vitest';
import { agentRecordOf } from '../../src/covenant/events.js';
import { IssuerInfo, type LedgerEvent } from '../../src/schema.js';

const outcome = (ok: boolean | string, i: number, contract: LedgerEvent['contract'] = 'vault'): LedgerEvent => ({
  contract,
  event: 'OutcomeRecorded',
  kind: 'state',
  blockNumber: String(100 + i),
  txHash: `0x${String(i).padStart(64, '0')}`,
  logIndex: 0,
  timestamp: null,
  amountWei: null,
  args: { agentId: '7', value: '-100', outcome: 'abandoned', ok },
});

describe('Flap DoS D-3: the agent record a vault writes', () => {
  it('counts accepted and refused outcomes from the vault events', () => {
    const r = agentRecordOf([outcome(true, 1), outcome(false, 2), outcome('false', 3), outcome('true', 4)], false);
    expect(r).toEqual({ vaultIsOperator: false, attempted: 4, recorded: 2, refused: 2 });
  });

  it('flags an operator-approved vault before any outcome is due', () => {
    expect(agentRecordOf([], true)).toEqual({ vaultIsOperator: true, attempted: 0, recorded: 0, refused: 0 });
  });

  it('ignores other events and launcher logs, and keeps an unknown operator state as null', () => {
    const other: LedgerEvent = { ...outcome(true, 5), event: 'Heartbeat' };
    const r = agentRecordOf([other, outcome(false, 6, 'launcher')], null);
    expect(r).toEqual({ vaultIsOperator: null, attempted: 0, recorded: 0, refused: 0 });
  });

  it('is part of the issuer shape the API returns', () => {
    const base = { teamWallet: null, agentId: '7', identityRegistry: null, registrationUri: null, ownerMatchesTeam: null, reputation: null };
    expect(IssuerInfo.parse({ ...base, agentRecord: agentRecordOf([outcome(false, 1)], true) }).agentRecord?.refused).toBe(1);
    expect(IssuerInfo.parse({ ...base, agentRecord: null }).agentRecord).toBeNull();
  });
});
