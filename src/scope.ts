import { scope, type } from "arktype";

/**
 * Shared ArkType scope for the generated validators.
 *
 * JSON Schema's `"type": "object"` means a non-array object, but ArkType's
 * `object` keyword also accepts arrays. `record` restores the JSON Schema
 * meaning, so a field measured as an object reports an array as a wrong type.
 */
export const $ = scope({
  record: type("object").narrow(
    (value, ctx) => !Array.isArray(value) || ctx.mustBe("a non-array object"),
  ),
});
