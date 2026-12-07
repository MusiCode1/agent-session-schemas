export type { CatalogEntry, CatalogRecord } from "./catalog-types";
export { catalog } from "./generated/catalog";
export * from "./generated/types";
export * as validators from "./generated/validators";
export { $ } from "./scope";
export { schemaFor, typeOf, validateRecord, EMPTY_RECORD, type FieldType, type Violation, type ViolationKind } from "./validate";
export { checkCorpus, violationKey, SOURCES, type CheckOptions, type CheckReport, type Presence, type Source, type Unreadable, type ViolationStat } from "./corpus";
export { recordDrift, type DriftResult, type KnownViolation, type Missing } from "./drift";
