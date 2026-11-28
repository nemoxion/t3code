import * as Schema from "effect/Schema";

export const PdfReviewComment = Schema.Struct({
  id: Schema.String,
  page: Schema.Number,
  index: Schema.Number,
  type: Schema.String,
  author: Schema.String,
  comment: Schema.String,
  text: Schema.String,
});
export type PdfReviewComment = typeof PdfReviewComment.Type;
export const PdfReviewSaveResult = Schema.Struct({
  path: Schema.String,
  originalPath: Schema.optionalKey(Schema.String),
  comments: Schema.optionalKey(Schema.Array(PdfReviewComment)),
  commentsError: Schema.optionalKey(Schema.String),
});
