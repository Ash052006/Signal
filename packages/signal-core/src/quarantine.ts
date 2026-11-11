import type {
  FailureClassification,
  QuarantineEntry,
  QuarantineFile,
  QuarantinePlan,
  TamperingFinding
} from "./types.js";

export interface QuarantineInput {
  classifications: FailureClassification[];
  tampering?: TamperingFinding[];
  existing?: QuarantineFile;
}

function toEntry(classification: FailureClassification): QuarantineEntry {
  return {
    testId: classification.testId,
    name: classification.name,
    ...(classification.file ? { file: classification.file } : {}),
    classification: classification.classification,
    reason: classification.evidence[0] ?? classification.classification,
    confidence: classification.confidence
  };
}

/** Build a deterministic quarantine registry. Signal never writes it to disk itself. */
export function buildQuarantinePlan(input: QuarantineInput): QuarantinePlan {
  const notes: string[] = [];
  const byId = new Map<string, QuarantineEntry>();

  for (const classification of input.classifications) {
    if (classification.classification !== "REAL") {
      byId.set(classification.testId, toEntry(classification));
    }
  }

  const realIds = new Set(
    input.classifications
      .filter((classification) => classification.classification === "REAL")
      .map((classification) => classification.testId)
  );

  for (const existing of input.existing?.entries ?? []) {
    if (existing.classification === "REAL") continue;
    if (!byId.has(existing.testId) && !realIds.has(existing.testId)) {
      byId.set(existing.testId, existing);
    }
  }

  const entries = [...byId.values()].sort((a, b) => a.testId.localeCompare(b.testId));
  const doNotQuarantine = input.classifications
    .filter((classification) => classification.classification === "REAL")
    .map(toEntry)
    .sort((a, b) => a.testId.localeCompare(b.testId));

  for (const entry of doNotQuarantine) {
    const existing = input.existing?.entries.find((item) => item.testId === entry.testId);
    if (existing) {
      notes.push(`${entry.testId} is REAL and was removed from the existing quarantine registry.`);
    }
  }

  const kept = (input.existing?.entries ?? []).filter(
    (existing) => !input.classifications.some((item) => item.testId === existing.testId)
  );
  if (kept.length > 0) {
    notes.push(
      `Kept ${kept.length} existing quarantined test(s) that did not appear in this run. Remove them manually when they are stable.`
    );
  }

  const highTampering = (input.tampering ?? []).filter((item) => item.severity === "high");
  if (highTampering.length > 0) {
    notes.push(
      "High-severity test tampering was detected. Quarantine does not excuse tampering; fix the test change first."
    );
  }
  notes.push("Quarantine is advisory. Review every entry before committing signal.quarantine.json.");

  const file: QuarantineFile = { version: 1, entries };
  return {
    entries,
    doNotQuarantine,
    fileContents: `${JSON.stringify(file, null, 2)}\n`,
    notes
  };
}
