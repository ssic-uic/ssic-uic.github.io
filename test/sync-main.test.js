// Runs the whole sync offline against fake ORCID / Crossref / OpenAlex answers.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const YAML = require("yaml");

const article = (title, extra = {}) => ({ type: "journal-article", title: [title], author: [{ given: "Jordi", family: "Cabana" }],
  "container-title": ["Chemistry of Materials"], "short-container-title": ["Chem. Mater."], volume: "1", page: "1-10", issued: { "date-parts": [[2026, 1, 5]] }, ...extra });
const crossref = {
  "10.1/listed": article("A listed paper that became odd", { type: "posted-content" }), // must stay anyway
  "10.1/new": article("A new peer-reviewed article", { author: [{ given: "Hong", family: "Li" }, { given: "Neelam", family: "Sunariwal" }, { given: "Jordi", family: "Cabana" }] }),
  "10.1/abstract": article("A meeting abstract", { "container-title": ["Microscopy and Microanalysis"], page: "1-2" }),
  "10.1/notours": article("Somebody else's paper", { author: [{ given: "A", family: "Other" }] }),
  "10.1/other": article("Another work entirely"),
  "10.1/oa": article("Found by OpenAlex"),
};
const orcid = { group: [
  ["A listed paper that became odd", "10.1/listed"], ["A new peer-reviewed article", "10.1/new"], ["A meeting abstract", "10.1/abstract"],
  ["Somebody else's paper", "10.1/notours"], ["My abstract with the wrong DOI", "10.1/other"], ["A seen entry without a DOI", ""], ["A new entry without a DOI", ""],
].map(([t, d]) => ({ "work-summary": [{ title: { title: { value: t } }, type: "journal-article", "publication-date": { year: { value: "2026" } } }],
  "external-ids": { "external-id": d ? [{ "external-id-type": "doi", "external-id-value": d, "external-id-relationship": "self" }] : [] } })) };
const au = (name, corr) => ({ author: { display_name: name }, is_corresponding: corr });
const openalex = { results: [
  { doi: "https://doi.org/10.1/oa", title: "Found by OpenAlex", publication_year: 2026, type: "article" },
  // OpenAlex says someone else is corresponding, but the owner has said otherwise: the owner wins
  { doi: "https://doi.org/10.1/listed", title: "A listed paper that became odd", publication_year: 2025, type: "article", authorships: [au("Jordi Cabana", false), au("A. Other", true)] },
  { doi: "https://doi.org/10.1/corr", title: "Mine as corresponding", publication_year: 2025, type: "article", authorships: [au("A. Student", false), au("Jordi Cabana", true)] },
  { doi: "https://doi.org/10.1/notcorr", title: "Someone else corresponding", publication_year: 2025, type: "article", authorships: [au("Jordi Cabana", false), au("A. Other", true)] },
  { doi: "https://doi.org/10.1/kept", title: "Known before, silent now", publication_year: 2024, type: "article", authorships: [au("Jordi Cabana", false)] },
], meta: { count: 5 } };

function fakeFetch(url) {
  const ok = body => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  if (url.includes("pub.orcid.org")) return ok(orcid);
  if (url.includes("api.openalex.org")) return ok(openalex);
  const doi = decodeURIComponent(url.split("/works/")[1].split("?")[0]);
  return crossref[doi] ? ok({ message: crossref[doi] }) : Promise.resolve({ ok: false, status: 404 });
}

test("listed papers stay; only new items reach the owner", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sync-"));
  const w = (f, v) => fs.writeFileSync(path.join(dir, f), typeof v === "string" ? v : YAML.stringify(v));
  const listed = (doi, title, year, extra = {}) => ({ year, title, authors: "J. Cabana", journal: "Chem. Mater.", citation: "1, 1", url: `https://doi.org/${doi}`, doi, themes: ["ion"], themes_set_by: "owner", ...extra });
  w("publications.yml", "# header\n" + YAML.stringify([
    listed("10.1/listed", "A listed paper that became odd", 2025, { corresponding: true, corresponding_set_by: "owner" }),
    listed("10.1/corr", "Mine as corresponding", 2025),
    listed("10.1/notcorr", "Someone else corresponding", 2025),
    listed("10.1/kept", "Known before, silent now", 2024, { corresponding: true, corresponding_set_by: "openalex", journal: "Chemistry of Materials" }),
    listed("10.1/unknown", "Recent, nobody flagged", 2026),
    listed("10.1/old", "Old, nobody flagged", 2003, { authors: "X. Li and J. Cabana", journal: "Weird J." }),
    listed("10.1/fixed", "Insertion in LiMnPO4 via Two Phases", 2019, { title_set_by: "owner" }),
  ]));
  crossref["10.1/fixed"] = article("Insertion in LiMnPO4via Two Phases", { issued: { "date-parts": [[2019, 3, 1]] } });
  for (const [d, t] of [["10.1/unknown", "Recent, nobody flagged"], ["10.1/old", "Old, nobody flagged"], ["10.1/corr", "Mine as corresponding"], ["10.1/notcorr", "Someone else corresponding"], ["10.1/kept", "Known before, silent now"]]) crossref[d] = article(t, { issued: { "date-parts": [[{ K: 2024, R: 2026, O: 2003 }[t[0]] || 2025, t[0] === "R" ? 6 : 1, 1]] },
    ...(t[0] === "O" ? { author: [{ given: "Xin", family: "Li" }, { given: "Jordi", family: "Cabana" }] } : {}) });
  w("extra-papers.yml", []); w("excluded.yml", []);
  // group members: Haifeng Li is an alum; other Lis are on listed papers, so a new "H. Li" is uncertain
  w("people.yml", { pi: { name: "Jordi Cabana" }, grads: [{ name: "Neelam Sunariwal" }] });
  w("alumni.yml", { groups: [{ role: "Graduate Students", people: ["Haifeng Li"] }] });
  w("group-authors.yml", []);
  w("journals.yml", [{ cas: "Chem. Mater.", also: ["Chemistry of Materials"] }]);
  // the owner's Research-page choice for ion: two papers shown, one declined
  w("research.yml", { themes: [{ key: "ion", title: "Ion transport", question: "q", text: "t", papers: ["10.1/listed", "10.1/kept"], not_shown: ["10.1/corr"] }] });
  w("known.yml", [{ kind: "orcid-no-doi", title: "A seen entry without a DOI" }]);
  w("review.yml", [{ kind: "not-author", title: "Somebody else's paper", doi: "10.1/notours", detail: "x", first_seen: "2026-01-01" }]);

  Object.assign(process.env, { ORCID: "0000-0000-0000-0000", DATA_DIR: dir, OPENALEX_API_KEY: "" });
  const realFetch = global.fetch, realLog = console.log;
  global.fetch = fakeFetch; console.log = () => {};
  delete require.cache[require.resolve("../scripts/sync-publications.js")];
  try { await require("../scripts/sync-publications.js").main(); }
  finally { global.fetch = realFetch; console.log = realLog; delete process.env.DATA_DIR; }

  const pubs = YAML.parse(fs.readFileSync(path.join(dir, "publications.yml"), "utf8"));
  const titles = pubs.map(p => p.title);
  assert.ok(titles.includes("A listed paper that became odd"), "a listed paper was removed");
  assert.deepStrictEqual(pubs.find(p => p.doi === "10.1/listed").themes, ["ion"], "owner's themes changed");
  const fixed = pubs.find(p => p.doi === "10.1/fixed");
  assert.deepStrictEqual([fixed.title, fixed.title_set_by], ["Insertion in LiMnPO4 via Two Phases", "owner"], "owner's title replaced by Crossref's");
  assert.ok(titles.includes("A new peer-reviewed article"), "new article not added");
  assert.ok(!titles.includes("A meeting abstract"), "abstract was added");
  assert.ok(!titles.includes("Somebody else's paper"), "non-author paper was added");

  const excluded = YAML.parse(fs.readFileSync(path.join(dir, "excluded.yml"), "utf8"));
  assert.ok(excluded.some(e => e.doi === "10.1/abstract"), "abstract not recorded as excluded");

  const review = YAML.parse(fs.readFileSync(path.join(dir, "review.yml"), "utf8"));
  const kinds = Object.fromEntries(review.map(i => [i.title, i]));
  assert.strictEqual(kinds["Somebody else's paper"].first_seen, "2026-01-01", "first_seen not kept");
  assert.strictEqual(kinds["My abstract with the wrong DOI"].kind, "orcid-wrong-doi");
  assert.strictEqual(kinds["A new entry without a DOI"].kind, "orcid-no-doi");
  assert.strictEqual(kinds["Found by OpenAlex"].kind, "openalex-find");
  assert.ok(!kinds["A seen entry without a DOI"], "a known item was raised again");
  assert.ok(!titles.includes("Found by OpenAlex"), "OpenAlex find was added without the owner");

  // corresponding authorship
  const by = d => pubs.find(p => p.doi === d);
  assert.deepStrictEqual([by("10.1/listed").corresponding, by("10.1/listed").corresponding_set_by], [true, "owner"], "owner's word changed");
  assert.deepStrictEqual([by("10.1/corr").corresponding, by("10.1/corr").corresponding_set_by], [true, "openalex"]);
  assert.strictEqual(by("10.1/notcorr").corresponding, false);
  assert.strictEqual(by("10.1/kept").corresponding, true, "a known value was lost when OpenAlex went silent");
  // the new 2026 article has no OpenAlex flags but a guessed theme could put it on the Research page
  const newOne = by("10.1/new");
  assert.strictEqual(newOne.corresponding, undefined);
  // group members: every proposed bold on the new paper is held and asked about; the doubtful one says why
  assert.deepStrictEqual(newOne.group_check, ["H. Li", "N. Sunariwal"], "proposed bolds not held");
  const ga = review.filter(i => i.kind === "group-author");
  assert.strictEqual(ga.length, 2, "one question per proposed bold");
  assert.match(ga.find(i => /H\. Li/.test(i.detail)).detail, /Is "H\. Li" on this paper Haifeng Li.*Check carefully: other people named Li/);
  assert.match(ga.find(i => /Sunariwal/.test(i.detail)).detail, /New paper; please confirm/);
  assert.ok(!kinds["A listed paper that became odd"] || kinds["A listed paper that became odd"].kind !== "group-author", "listed papers are not asked about");
  const { boldAuthors, groupMembers } = require("../lib/group-authors.js");
  const M = groupMembers({ grads: [{ name: "Neelam Sunariwal" }] }, [{ people: ["Haifeng Li"] }]);
  assert.deepStrictEqual(boldAuthors(newOne, M, []), [], "held authors were bolded");
  assert.deepStrictEqual(boldAuthors(newOne, M, [{ name: "Neelam Sunariwal", confirmed: ["10.1/new"] }]), ["N. Sunariwal"], "confirmed author not bolded");

  // Research page: a newer ion paper (corresponding unknown) is a question; nothing changes by itself
  assert.strictEqual(kinds["Recent, nobody flagged"]?.kind, "research-candidate", "newer candidate not raised");
  assert.ok(!kinds["Mine as corresponding"], "a paper the owner declined was raised");
  assert.ok(!kinds["Someone else corresponding"], "a paper where he isn't corresponding was raised");
  assert.notStrictEqual(kinds["Old, nobody flagged"]?.kind, "research-candidate", "a paper older than the shown ones was raised");
  // journals: full titles become CAS forms; an unknown journal is a question and keeps its name
  assert.strictEqual(by("10.1/kept").journal, "Chem. Mater.", "journal not abbreviated");
  assert.strictEqual(by("10.1/old").journal, "Weird J.");
  assert.ok(review.some(i => i.kind === "journal-name" && i.doi === "10.1/old" && /Weird J\./.test(i.detail)), "unknown journal not asked about");
  const research = YAML.parse(fs.readFileSync(path.join(dir, "research.yml"), "utf8"));
  assert.deepStrictEqual(research.themes[0].papers, ["10.1/listed", "10.1/kept"], "the sync changed the owner's papers");
  assert.ok(!kinds["Mine as corresponding"] && !kinds["Someone else corresponding"], "known papers raised");
});
