import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import conf from "../src/conf/conf.js";
import { Member } from "../src/models/member.model.js";
import { RiplMaster } from "../src/models/riplMaster.model.js";
import { MemberRiplAcceptance } from "../src/models/memberRiplAcceptance.model.js";
import { hashRiplContent } from "../src/services/ripl.service.js";

const readArg = (name) => {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : "";
};
const apply = process.argv.includes("--apply");
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const snapshotDir = path.resolve(
  readArg("--snapshot-dir") || process.env.RIPL_SNAPSHOT_DIR || path.join(scriptDir, "ripl-history-snapshots"),
);
const manifestText = await fs.readFile(path.join(snapshotDir, "manifest.json"), "utf8");
const manifestHash = hashRiplContent(manifestText);
const manifest = JSON.parse(manifestText);
const snapshots = [];
for (const item of manifest.snapshots || []) {
  const content = await fs.readFile(path.join(snapshotDir, item.file), "utf8");
  const contentHash = hashRiplContent(content);
  if (contentHash !== item.sha256) throw new Error(`RIPL snapshot hash mismatch: ${item.file}`);
  const latest = item.agreementTo === "2026-12-01";
  const knownRange = item.agreementFrom && item.agreementTo;
  const dateLabel = knownRange ? `${item.agreementFrom}–${item.agreementTo}` : "tanggal tidak diketahui";
  const legacyLabel = item.storedVersionLabel === "(kosong)" ? "Versi lama tidak diketahui" : item.storedVersionLabel;
  snapshots.push({
    versionKey: `ripl-import-${contentHash.slice(0, 12)}`,
    displayLabel: `${legacyLabel} · ${dateLabel}`,
    title: "Ringkasan Informasi Produk dan Layanan — Tabungan Koperasi",
    content,
    contentHash,
    status: latest ? "active" : "archived",
    imported: true,
    historicalFrom: item.agreementFrom ? new Date(`${item.agreementFrom}T00:00:00.000Z`) : null,
    historicalTo: item.agreementTo ? new Date(`${item.agreementTo}T23:59:59.999Z`) : null,
    sourceVersionLabel: item.storedVersionLabel,
  });
}

if (process.argv.includes("--validate-only")) {
  console.log(JSON.stringify({ validated: snapshots.length, snapshots: snapshots.map(({ versionKey, contentHash, sourceVersionLabel, historicalFrom, historicalTo }) => ({ versionKey, contentHash, sourceVersionLabel, historicalFrom, historicalTo })) }, null, 2));
  process.exit(0);
}
if (!conf.mongodbUri) {
  console.error("MongoDB connection is not configured.");
  process.exit(2);
}

await mongoose.connect(conf.mongodbUri);
try {
  const completedImport = await RiplMaster.findOne({ historicalImportManifestHash: manifestHash }).select("versionKey").lean();
  if (completedImport) {
    console.log(JSON.stringify({ mode: "SKIP", reason: "audited RIPL history already imported", manifestHash, versionKey: completedImport.versionKey }, null, 2));
    process.exitCode = 0;
  } else {
  const existingActive = await RiplMaster.findOne({ status: "active" }).select("versionKey").lean();
  const latestSnapshot = snapshots.find((item) => item.status === "active");
  if (!latestSnapshot) throw new Error("The audited snapshot manifest has no latest dated RIPL entry.");

  const members = await Member.find({ riplText: { $type: "string", $ne: "" } })
    .select("uuid riplText riplVersion riplAgreedAt signatureImage")
    .lean();
  const snapshotByHash = new Map(snapshots.map((item) => [item.contentHash, item]));
  const acceptanceOps = [];
  const memberCountByHash = new Map();
  let unmatchedMemberSnapshots = 0;
  for (const member of members) {
    const contentHash = hashRiplContent(member.riplText);
    memberCountByHash.set(contentHash, (memberCountByHash.get(contentHash) || 0) + 1);
    const snapshot = snapshotByHash.get(contentHash);
    if (!snapshot) {
      unmatchedMemberSnapshots += 1;
      continue;
    }
    acceptanceOps.push({
      updateOne: {
        filter: { memberUuid: member.uuid, versionKey: snapshot.versionKey },
        update: { $setOnInsert: {
          memberUuid: member.uuid,
          memberId: member._id,
          versionKey: snapshot.versionKey,
          versionLabel: snapshot.displayLabel,
          title: snapshot.title,
          acceptedText: member.riplText,
          contentHash,
          signatureImage: member.signatureImage || "",
          source: "historical_import",
          acceptedAt: member.riplAgreedAt || null,
        } },
        upsert: true,
      },
    });
  }

  const preview = {
    mode: apply ? "APPLY" : "DRY RUN",
    riplVersions: snapshots.length,
    versionHashes: snapshots.map(({ versionKey, contentHash, sourceVersionLabel, historicalFrom, historicalTo }, index) => ({
      versionKey,
      contentHash,
      sourceVersionLabel,
      historicalFrom,
      historicalTo,
      expectedMemberCount: manifest.snapshots[index]?.memberCount ?? null,
      matchedMemberCount: memberCountByHash.get(contentHash) || 0,
    })),
    memberSnapshotsRead: members.length,
    acceptanceReceiptsToUpsert: acceptanceOps.length,
    unmatchedMemberSnapshots,
    initialActiveVersion: latestSnapshot.versionKey,
    currentActiveVersion: existingActive?.versionKey || null,
  };
  console.log(JSON.stringify(preview, null, 2));

  const missingExpectedRecords = snapshots.filter((snapshot, index) => {
    const expectedCount = Number(manifest.snapshots[index]?.memberCount || 0);
    return expectedCount > (memberCountByHash.get(snapshot.contentHash) || 0);
  });
  if (unmatchedMemberSnapshots || missingExpectedRecords.length) {
    throw new Error("Historical RIPL import stopped before writing: member snapshots do not fully match the audited manifest.");
  }

  if (!apply) {
    console.log("No database writes performed. Pass --apply to persist these verified records.");
    process.exitCode = 0;
  } else {
    const masterOps = snapshots.map((item) => ({
      updateOne: {
        filter: { contentHash: item.contentHash },
        update: { $setOnInsert: {
          versionKey: item.versionKey,
          displayLabel: item.displayLabel,
          title: item.title,
          content: item.content,
          contentHash: item.contentHash,
          status: existingActive ? "archived" : item.status,
          imported: true,
          historicalFrom: item.historicalFrom,
          historicalTo: item.historicalTo,
          activatedAt: !existingActive && item.status === "active" ? new Date() : null,
        } },
        upsert: true,
      },
    }));
    if (masterOps.length) await RiplMaster.bulkWrite(masterOps, { ordered: true });

    if (!existingActive) {
      await RiplMaster.updateOne(
        { versionKey: latestSnapshot.versionKey },
        { $set: { status: "active", activatedAt: new Date() } },
      );
    }
    if (acceptanceOps.length) await MemberRiplAcceptance.bulkWrite(acceptanceOps, { ordered: false });
    await RiplMaster.updateOne(
      { versionKey: latestSnapshot.versionKey, contentHash: latestSnapshot.contentHash },
      { $set: { historicalImportManifestHash: manifestHash } },
    );
    console.log("RIPL versions and historical member acceptance receipts were upserted; member registration/status/balance fields were not changed.");
  }
  }
} finally {
  await mongoose.disconnect();
}
