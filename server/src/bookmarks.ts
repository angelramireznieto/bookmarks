import { Router } from "express";
import type { Database } from "better-sqlite3";
import { z } from "zod";
import {
  FAVORITE_FILTER_VALUE,
  SEARCH_MAX_LENGTH,
  TAG_MAX_LENGTH,
  TAG_SEPARATOR,
  TAGS_MAX_COUNT,
  TITLE_MAX_LENGTH,
  type Bookmark,
  type BookmarkUpdate,
  type ListBookmarksQuery,
  type NewBookmark,
  type ValidationError,
} from "../../contracts/types.js";

// SQLite has no boolean type: favorite is stored as 0 or 1.
type Row = { id: number; url: string; title: string; created_at: string; favorite: number };
type TagRow = { bookmark_id: number; tag: string };

const toBookmark = (row: Row, tags: string[]): Bookmark => ({
  id: row.id,
  url: row.url,
  title: row.title,
  createdAt: row.created_at,
  tags,
  favorite: row.favorite === 1,
});

// ASCII-only case folding (bookmark-tags D18), matching SQLite's NOCASE collation used by bookmark_tags.
const foldAscii = (tag: string) => tag.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Trims, drops blanks, and merges case-insensitive duplicates, keeping the first spelling and position. */
function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim();
    const key = foldAscii(tag);
    if (tag === "" || seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
}

// Order matters (contract): type check, normalize, then validate the normalized list.
// Only an absent key means []; an explicit null still reaches the type check and fails.
const tagsSchema = z
  .unknown()
  .transform((value, ctx) => {
    if (!Array.isArray(value) || !value.every((tag) => typeof tag === "string")) {
      ctx.issues.push({ code: "custom", message: "Tags must be a list of text values", input: value });
      return z.NEVER;
    }
    const tags = normalizeTags(value);
    // One message per field: if several rules fail, report commas, then length, then count.
    const problem = tags.some((tag) => tag.includes(TAG_SEPARATOR))
      ? "Tags can't contain commas"
      : tags.some((tag) => [...tag].length > TAG_MAX_LENGTH)
        ? `Each tag must be at most ${TAG_MAX_LENGTH} characters`
        : tags.length > TAGS_MAX_COUNT
          ? `A bookmark can have at most ${TAGS_MAX_COUNT} tags`
          : undefined;
    if (problem) {
      ctx.issues.push({ code: "custom", message: problem, input: value });
      return z.NEVER;
    }
    return tags;
  })
  .optional();

// Every LIKE carries this clause: without it SQLite has no escape character at all.
const LIKE_ESCAPE = "ESCAPE '\\'";

/** Makes a search term literal inside a LIKE pattern (search D4): `\`, `%` and `_` get a backslash, in one pass. */
const escapeLike = (term: string) => term.replace(/[\\%_]/g, (c) => "\\" + c);

export function validationError(fields: ValidationError["error"]["fields"], message = "Validation failed"): ValidationError {
  return { error: { message, fields } };
}

const newBookmarkSchema = z.object({
  url: z
    .string({ error: "URL is required" })
    .trim()
    .pipe(z.url({ protocol: /^(https?|ftp)$/, error: "URL must be a valid http:// or https:// address" })),
  title: z
    .string({ error: "Title is required" })
    .trim()
    .min(1, "Title is required")
    // .max() counts UTF-16 units; the limit is in characters, so an emoji counts once.
    .refine((title) => [...title].length <= TITLE_MAX_LENGTH, `Title must be at most ${TITLE_MAX_LENGTH} characters`),
  tags: tagsSchema,
}) satisfies z.ZodType<NewBookmark>;

// Express parses `?tag=a&tag=b` as an array and `?tag[x]=a` as an object; both are rejected.
// Blank after trimming means no filter.
// `favorite` is matched exactly (no trimming or case folding): only "true" filters, "" or absent
// means no filter, and anything else (false, TRUE, " true", arrays, objects) is rejected.
// `search` is trimmed like `tag` (repeats and brackets rejected the same way), limited in code
// points after trimming, and split on runs of whitespace into terms; blank means no terms.
// Terms are not case-folded or escaped here: both belong next to the SQL, which folds ASCII only.
// All keys live in one object schema, so a bad tag, favorite and search are reported together.
// Exported for tests.
export const listQuerySchema = z
  .object({
    tag: z
      .string({ error: "Filter by one tag at a time" })
      .trim()
      .optional()
      .transform((tag) => tag || undefined),
    favorite: z
      .enum([FAVORITE_FILTER_VALUE, ""], { error: "Use favorite=true to show only favorites" })
      .optional()
      .transform((favorite) => favorite === FAVORITE_FILTER_VALUE),
    search: z
      .string({ error: "Search for one text at a time" })
      .trim()
      // .max() counts UTF-16 units; the limit is in characters, so an emoji counts once.
      .refine((search) => [...search].length <= SEARCH_MAX_LENGTH, `Search must be at most ${SEARCH_MAX_LENGTH} characters`)
      .optional()
      // The same whitespace set as trim, so a trimmed non-empty value never yields empty terms.
      // Exact duplicates are dropped; they cannot change the result.
      .transform((search) => (search ? [...new Set(search.split(/\s+/))] : [])),
  })
  .transform(({ search, ...filters }) => ({ ...filters, terms: search })) satisfies z.ZodType<
  { tag?: string; favorite: boolean; terms: string[] },
  ListBookmarksQuery
>;

// Digits only, so "1.5", "1e2" and "-1" are rejected rather than coerced.
const bookmarkParamsSchema = z.object({
  id: z.string().regex(/^[1-9]\d*$/, "Id must be a positive integer").transform(Number),
});

// Strict on purpose (contract): a body like { title: "x" } must fail, not be a silent no-op.
// The root messages replace zod's defaults ("Invalid input: expected object, ...", "Unrecognized key").
const bookmarkUpdateSchema = z.strictObject(
  { favorite: z.boolean({ error: "Favorite must be true or false" }) },
  {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? "Only favorite can be changed"
        : issue.code === "invalid_type"
          ? "Request body must be a JSON object"
          : undefined,
  },
) satisfies z.ZodType<BookmarkUpdate>;

// Keeps the first message per field, matching the contract's flat `fields` map.
function toValidationError(error: z.ZodError): ValidationError {
  const { formErrors, fieldErrors } = z.flattenError(error);
  const fields = Object.fromEntries(
    Object.entries(fieldErrors).map(([field, messages]) => [field, (messages as string[])[0]]),
  );
  return validationError(fields, formErrors[0]);
}

export function bookmarksRouter(db: Database) {
  const router = Router();

  // Nothing is written unless the bookmark and all its tags are.
  const createBookmark = (url: string, title: string, tags: string[]) =>
    db.transaction(() => {
      const row = db
        .prepare("INSERT INTO bookmarks (url, title, created_at) VALUES (?, ?, ?) RETURNING id, url, title, created_at, favorite")
        .get(url, title, new Date().toISOString()) as Row;
      const insertTag = db.prepare("INSERT INTO bookmark_tags (bookmark_id, position, tag) VALUES (?, ?, ?)");
      tags.forEach((tag, position) => insertTag.run(row.id, position, tag));
      return toBookmark(row, tags);
    })();

  router.get("/", (req, res) => {
    const query = listQuerySchema.safeParse(req.query);
    if (!query.success) {
      res.status(400).json(toValidationError(query.error));
      return;
    }
    const { tag, favorite, terms } = query.data;
    // Filters combine with AND (favorites D5, search D7). Only fixed SQL goes in the string; the
    // tag is bound as @tag and each search term as @s0, @s1, ... One params object serves both
    // queries below, since better-sqlite3 throws on a missing named parameter.
    const conditions: string[] = [];
    const params: Record<string, string> = {};
    // NOCASE folds ASCII letters only, matching bookmark-tags D18 and the tag index.
    if (tag) {
      conditions.push("id IN (SELECT bookmark_id FROM bookmark_tags WHERE tag = @tag COLLATE NOCASE)");
      params.tag = tag;
    }
    if (favorite) conditions.push("favorite = 1");
    // One condition per term (search D19): the term must lie inside the title, the url, or a single tag.
    // SQLite's LIKE folds ASCII letters only, the same rule as the tag filter (search D2); the term is
    // deliberately not case-folded in JS.
    terms.forEach((term, i) => {
      conditions.push(
        `(title LIKE @s${i} ${LIKE_ESCAPE} OR url LIKE @s${i} ${LIKE_ESCAPE}` +
          ` OR id IN (SELECT bt.bookmark_id FROM bookmark_tags bt WHERE bt.tag LIKE @s${i} ${LIKE_ESCAPE}))`,
      );
      params[`s${i}`] = `%${escapeLike(term)}%`;
    });
    const filter = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    // Filters never change the order (favorites D6).
    const rows = db
      .prepare(`SELECT id, url, title, created_at, favorite FROM bookmarks ${filter} ORDER BY created_at DESC, id DESC`)
      .all(params) as Row[];
    // One query for the listed bookmarks' tags (all of them, not just the matching one), grouped in JS.
    const tagFilter = filter ? `WHERE bookmark_id IN (SELECT id FROM bookmarks ${filter})` : "";
    const tagsById = new Map<number, string[]>();
    const tagRows = db
      .prepare(`SELECT bookmark_id, tag FROM bookmark_tags ${tagFilter} ORDER BY bookmark_id, position`)
      .all(params) as TagRow[];
    for (const { bookmark_id, tag } of tagRows) {
      const tags = tagsById.get(bookmark_id);
      if (tags) tags.push(tag);
      else tagsById.set(bookmark_id, [tag]);
    }
    res.json(rows.map((row) => toBookmark(row, tagsById.get(row.id) ?? [])));
  });

  router.post("/", (req, res) => {
    const result = newBookmarkSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json(toValidationError(result.error));
      return;
    }
    const { url, title, tags = [] } = result.data;
    res.status(201).json(createBookmark(url, title, tags));
  });

  router.patch("/:id", (req, res) => {
    // Both parts are checked before responding, so a bad id and a bad body are reported together.
    const params = bookmarkParamsSchema.safeParse(req.params);
    const body = bookmarkUpdateSchema.safeParse(req.body);
    if (!params.success || !body.success) {
      const idError = params.success ? undefined : toValidationError(params.error).error;
      const bodyError = body.success ? undefined : toValidationError(body.error).error;
      res.status(400).json(
        validationError(
          { ...idError?.fields, ...bodyError?.fields },
          bodyError?.message,
        ),
      );
      return;
    }
    // No "AND favorite != ?": SQLite returns the row even when the value is unchanged, so
    // marking a favorite again (or unmarking a non-favorite) is a 200, not a 404 (favorites D3).
    const row = db
      .prepare("UPDATE bookmarks SET favorite = ? WHERE id = ? RETURNING id, url, title, created_at, favorite")
      .get(body.data.favorite ? 1 : 0, params.data.id) as Row | undefined;
    if (!row) {
      res.status(404).json(validationError({}, "Bookmark not found"));
      return;
    }
    const tags = (
      db.prepare("SELECT tag FROM bookmark_tags WHERE bookmark_id = ? ORDER BY position").all(row.id) as { tag: string }[]
    ).map(({ tag }) => tag);
    res.json(toBookmark(row, tags));
  });

  router.delete("/:id", (req, res) => {
    const result = bookmarkParamsSchema.safeParse(req.params);
    if (!result.success) {
      res.status(400).json(toValidationError(result.error));
      return;
    }
    const { changes } = db.prepare("DELETE FROM bookmarks WHERE id = ?").run(result.data.id);
    if (changes === 0) {
      res.status(404).json(validationError({}, "Bookmark not found"));
      return;
    }
    res.status(204).end();
  });

  return router;
}
