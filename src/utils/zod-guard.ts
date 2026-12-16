import { z } from "zod";

// zod 3 بيفحص كل عناصر القايمة حتى لو طولها عدّى الحد (.max)، وبيسجّل خطأ لكل عنصر غلط:
// قايمة فيها مليون عنصر كانت بتوقّف السيرفر كله ثواني (OPS-R-01).
// هنا القايمة اللي عدّت الحد بترجع خطأ واحد فورًا من غير ما نلمس العناصر. باقي السلوك زي ما هو.
type ArrayParser = { _parse(input: any): any; _def: { maxLength: { value: number; message?: string } | null; exactLength: { value: number; message?: string } | null }; __guarded?: boolean; _getOrReturnCtx(input: any): z.ParseContext };

const proto = z.ZodArray.prototype as unknown as ArrayParser;
if (!proto.__guarded) {
  proto.__guarded = true;
  const original = proto._parse;
  proto._parse = function (this: ArrayParser, input: any) {
    const cap = this._def.exactLength ?? this._def.maxLength;
    if (cap && Array.isArray(input.data) && input.data.length > cap.value) {
      z.addIssueToContext(this._getOrReturnCtx(input), {
        code: z.ZodIssueCode.too_big,
        maximum: cap.value,
        type: "array",
        inclusive: true,
        exact: this._def.exactLength !== null,
        message: cap.message,
      });
      return z.INVALID;
    }
    return original.call(this, input);
  };
}
