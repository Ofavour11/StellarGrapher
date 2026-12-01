import { xdr, type rpc } from "@stellar/stellar-sdk";

/** Network fee rates, in stroops, as published in the Soroban config settings. */
export interface FeeRates {
  perInstructionIncrement: bigint;
  perDiskReadEntry: bigint;
  perWriteEntry: bigint;
  perDiskRead1Kb: bigint;
  perWrite1Kb: bigint;
  perHistorical1Kb: bigint;
  perTxSize1Kb: bigint;
}

/** What a transaction consumes that is charged up front and never refunded. */
export interface ChargedResources {
  instructions: number;
  diskReadEntries: number;
  writeEntries: number;
  diskReadBytes: number;
  writeBytes: number;
  transactionSizeBytes: number;
}

const INSTRUCTIONS_INCREMENT = BigInt(10_000);
const KB = BigInt(1024);
/** Bytes the network adds to a transaction's size when charging for history. */
const TX_BASE_RESULT_SIZE = 300;
const RATES_TTL_MS = 10 * 60_000;

function feePerIncrement(value: number, rate: bigint, increment: bigint): bigint {
  return (BigInt(value) * rate + increment - BigInt(1)) / increment;
}

/**
 * The non-refundable part of a resource fee, following the network's own
 * calculation (`compute_transaction_resource_fee` in soroban-env-host).
 */
export function nonRefundableFee(r: ChargedResources, rates: FeeRates): bigint {
  return (
    feePerIncrement(r.instructions, rates.perInstructionIncrement, INSTRUCTIONS_INCREMENT) +
    // Written entries are charged as reads too.
    rates.perDiskReadEntry * BigInt(r.diskReadEntries + r.writeEntries) +
    rates.perWriteEntry * BigInt(r.writeEntries) +
    feePerIncrement(r.diskReadBytes, rates.perDiskRead1Kb, KB) +
    feePerIncrement(r.writeBytes, rates.perWrite1Kb, KB) +
    feePerIncrement(r.transactionSizeBytes + TX_BASE_RESULT_SIZE, rates.perHistorical1Kb, KB) +
    feePerIncrement(r.transactionSizeBytes, rates.perTxSize1Kb, KB)
  );
}

let cached: { rates: FeeRates; expiresAt: number } | undefined;

/** Read the current fee rates from the ledger. They change only by network vote, so are cached. */
export async function getFeeRates(server: rpc.Server): Promise<FeeRates> {
  if (cached && Date.now() < cached.expiresAt) return cached.rates;

  const ids = [
    xdr.ConfigSettingId.configSettingContractComputeV0(),
    xdr.ConfigSettingId.configSettingContractLedgerCostV0(),
    xdr.ConfigSettingId.configSettingContractLedgerCostExtV0(),
    xdr.ConfigSettingId.configSettingContractHistoricalDataV0(),
    xdr.ConfigSettingId.configSettingContractBandwidthV0(),
  ];
  const { entries } = await server.getLedgerEntries(
    ...ids.map((configSettingId) =>
      xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId }))
    )
  );

  // The RPC doesn't promise to answer in request order, so match on the setting ID.
  const setting = (index: number) => {
    const found = entries
      .map((e) => e.val.configSetting())
      .find((s) => s.switch().value === ids[index].value);
    if (!found) throw new Error(`Missing network config setting ${ids[index].name}`);
    return found;
  };
  const big = (value: { toString(): string }) => BigInt(value.toString());

  const ledgerCost = setting(1).contractLedgerCost();
  const rates: FeeRates = {
    perInstructionIncrement: big(setting(0).contractCompute().feeRatePerInstructionsIncrement()),
    perDiskReadEntry: big(ledgerCost.feeDiskReadLedgerEntry()),
    perWriteEntry: big(ledgerCost.feeWriteLedgerEntry()),
    perDiskRead1Kb: big(ledgerCost.feeDiskRead1Kb()),
    perWrite1Kb: big(setting(2).contractLedgerCostExt().feeWrite1Kb()),
    perHistorical1Kb: big(setting(3).contractHistoricalData().feeHistorical1Kb()),
    perTxSize1Kb: big(setting(4).contractBandwidth().feeTxSize1Kb()),
  };
  cached = { rates, expiresAt: Date.now() + RATES_TTL_MS };
  return rates;
}

/** Exported for testing only — forgets the cached fee rates. */
export function _clearFeeRatesCacheForTesting(): void {
  cached = undefined;
}
