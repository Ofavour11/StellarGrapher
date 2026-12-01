import { logger } from "@/lib/logger";
import { getAccount, isNotFound } from "@/lib/horizon";
import CopyButton from "@/components/CopyButton";
import ContractCard from "@/components/ContractCard";
import DetailRow from "@/components/DetailRow";
import SectionHeader from "@/components/SectionHeader";
import { balanceLabel, formatNumber, shortHash } from "@/lib/format";
import { getIndexedAccountContracts } from "@/lib/indexed-db";
import { getContractTtls } from "@/lib/soroban";
import { ACCOUNT_CONTRACT_PAGE_SIZE } from "@/lib/contract-lists";
import { notFound } from "next/navigation";
import type { Metadata } from "next";

export const dynamic = "force-dynamic";

interface Props { params: { id: string } }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const title = `Account ${shortHash(params.id, 6)}`;
  try {
    const account = await getAccount(params.id);
    const xlm = account.balances.find((b) => b.assetType === "native");
    const description = xlm
      ? `Stellar account ${params.id} — ${xlm.balance} XLM, ${account.subentryCount} subentries, ${account.signerCount} signers.`
      : `Stellar account ${params.id} — ${account.subentryCount} subentries, ${account.signerCount} signers.`;
    return {
      title,
      description,
      openGraph: { title, description },
    };
  } catch {
    return {
      title,
      description: `Stellar account ${params.id}.`,
    };
  }
}

export default async function AccountPage({ params }: Props) {
  let account;
  try {
    account = await getAccount(params.id);
  } catch (err) {
    // Only a real 404 means "no such account". Anything else — Horizon down,
    // a timeout, a 5xx — is our problem, not the reader's, and saying "not
    // found" would tell them something false about the chain.
    if (isNotFound(err)) notFound();
    throw err;
  }



  // Deployed contracts come from the optional indexer; its failure shouldn't take the page down.
  const contracts = await getIndexedAccountContracts(params.id, { limit: ACCOUNT_CONTRACT_PAGE_SIZE })
    .then((page) => page.items)
    .catch((err) => {
      logger.warn("[account] deployed contracts lookup failed", err);
      return [];
    });
  const ttls = await getContractTtls(contracts.map((c) => c.contractId));


  const flagLabels = [
    account.flags.authRequired && "auth required",
    account.flags.authRevocable && "auth revocable",
    account.flags.authImmutable && "auth immutable",
    account.flags.authClawbackEnabled && "clawback enabled",
  ].filter(Boolean);

  return (
    <div>
      <h1 className="text-2xl font-bold mb-1">Account</h1>
      <div className="flex items-start gap-2 mb-2">
        <p className="text-prism-muted font-mono text-sm break-all">{params.id}</p>
        <CopyButton value={params.id} what="account address" />
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-8 text-sm">
        <span className="text-prism-muted">Sequence number:</span>
        <span className="font-mono break-all">{account.sequence}</span>
        <CopyButton value={account.sequence} what="sequence number" />
      </div>

      <div className="rounded-xl border border-prism-border bg-prism-surface p-6 space-y-4 mb-8">
        <DetailRow label="Subentries" value={String(account.subentryCount)} />
        <DetailRow label="Signers" value={String(account.signerCount)} />
        <DetailRow label="Last Modified Ledger" value={`#${formatNumber(account.lastModifiedLedger)}`} />
        <DetailRow
          label="Thresholds"
          value={`low ${account.thresholds.low} / med ${account.thresholds.med} / high ${account.thresholds.high}`}
        />
        <DetailRow label="Flags" value={flagLabels.length > 0 ? flagLabels.join(", ") : "none"} />
      </div>

      {contracts.length > 0 && (
        <section className="mb-8">
          <SectionHeader title="Deployed Contracts" count={contracts.length} cap={ACCOUNT_CONTRACT_PAGE_SIZE} />
          <div className="space-y-2">
            {contracts.map((c) => (
              <ContractCard
                key={c.contractId}
                contractId={c.contractId}
                ttl={ttls[c.contractId]}
                detail={`Deployed at ledger #${formatNumber(c.deploymentLedger)}`}
              />
            ))}
          </div>
        </section>
      )}

      <h2 className="text-lg font-semibold mb-3">Balances</h2>
      <div className="rounded-xl border border-prism-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-prism-surface border-b border-prism-border">
            <tr>
              <th className="text-left px-4 py-3 text-prism-muted font-medium">Asset</th>
              <th className="text-right px-4 py-3 text-prism-muted font-medium">Balance</th>
            </tr>
          </thead>
          <tbody>
            {account.balances.map((b, i) => (
              <tr key={i} className="border-b border-prism-border last:border-0">
                <td className="px-4 py-3 font-mono text-xs">{balanceLabel(b)}</td>
                <td className="px-4 py-3 text-right font-mono text-xs">{b.balance}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
