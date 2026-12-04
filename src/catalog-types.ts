/** A validator as the generated code builds it: any ArkType type. */
export type Validator = (data: unknown) => unknown;

/** One modeled record kind of a schema file. */
export type CatalogRecord = {
  /** ArkType validator; rejects undeclared keys. */
  validator: Validator;
  /** Keys that must be present. */
  required: readonly string[];
  /** Every key the schema declares, required or optional. */
  declared: readonly string[];
};

/** One schema file (`schemas/<id>.json`) in runtime form. */
export type CatalogEntry = {
  /** File name without `.json`, e.g. `claude-code.records`. */
  id: string;
  /** Short name used in reports, e.g. `claude`, `codex`, `cursor.blob`. */
  cli: string;
  title: string;
  /** Field that selects the record kind, or null for a single-kind schema. */
  discriminator: string | null;
  /** Kinds that exist in the wild but are not modeled; they are not reported. */
  knownUnmodeled: readonly string[];
  /** Kind → record. A single-kind schema has the one key `*`. */
  records: Readonly<Record<string, CatalogRecord>>;
};
