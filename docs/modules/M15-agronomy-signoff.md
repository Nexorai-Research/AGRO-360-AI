# M15 agronomy knowledge: what to supply, how to check it, how to sign it off

Applies to UC-254 (pest and disease from a photo or symptoms), UC-255 (products for a problem) and UC-256 (crop advisory). These three are **advisory only**. The software never writes agronomy content itself: staff see only entries that a named expert has approved. With no approved entries every one of them says "no approved knowledge yet".

## 1. Roles

| Role                    | Who                                                                        | What they do                                                     |
| ----------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Author**              | An agronomist, or a trained staff member copying from a published source   | Fills the template or the form. Every entry starts as a DRAFT.   |
| **Reviewer (sign-off)** | A qualified agronomist (or the franchise owner on the agronomist's advice) | Checks each entry against its source and approves or rejects it. |
| **Importer**            | Anyone with the owner permission (`ai.governance.manage`)                  | Loads the spreadsheet. They become the author of every row.      |

The reviewer must be a **different person** from the author. The database refuses an approval by the author, so this cannot be skipped. An approved entry cannot be edited; to change it, retire it and add a new version.

## 2. What counts as a vetted source

Use one of these four, and write the exact reference in `sourceRef` (title, edition or year, page or section):

- `ICAR`: Indian Council of Agricultural Research publications and package of practices.
- `SAU`: a State Agricultural University package of practices (name the university).
- `KVK`: a Krishi Vigyan Kendra advisory (name the KVK and the date).
- `CIBRC_LABEL`: the label and leaflet of a product registered with the Central Insecticides Board and Registration Committee (Insecticides Act 1968). Use the registered label wording only.

Not acceptable: social media, forwarded messages, dealer or company brochures that are not the registered label, anything from memory without a reference.

## 3. Rules for what may be written

1. **No dose without a source.** Fill `doseText` only if the source itself states a dose; copy it word for word. If the source gives none, leave it empty. The software never makes up a dose.
2. **Recommend active ingredients, not brands.** `ingredients` is the list of active ingredients the source names. The product list (UC-255) then matches them against your catalogue and shows only products that are registered, not restricted or banned, and in stock.
3. **One problem per entry** (one pest, one disease, one deficiency or one weed on one crop), with its symptoms listed one by one. Symptoms are what staff and farmers can see, in simple words.
4. **Sowing, nutrient and irrigation entries need a summary** (the text of the schedule) and should name the stage and season.
5. **Names in Hindi and Marathi** help staff search; fill them when you are sure of the local term.
6. Do not copy long passages. Summarise in your own words and keep the reference; this also respects the publisher's copyright.

## 4. The spreadsheet

Template: `docs/modules/m15-agronomy-import-template.csv` (header only), also served by `GET /ai/agro/knowledge-template`. Fill it in Excel or Google Sheets, then **File > Save as > CSV (UTF-8)** so Hindi and Marathi letters are kept.

| Column                               | Required               | Meaning                                                                     |
| ------------------------------------ | ---------------------- | --------------------------------------------------------------------------- |
| `kind`                               | yes                    | PEST, DISEASE, DEFICIENCY, WEED, SOWING, NUTRIENT or IRRIGATION             |
| `crop`                               | yes                    | e.g. Tomato                                                                 |
| `nameEn` / `nameHi` / `nameMr`       | `nameEn` yes           | The problem or topic name                                                   |
| `stage`, `season`                    | no                     | Crop stage; season KHARIF, RABI or ZAID                                     |
| `symptoms`                           | yes for problems       | Several values separated by `;`                                             |
| `summary`                            | yes for practice kinds | The schedule or advice text                                                 |
| `cultural`, `biological`, `chemical` | no                     | Control measures in words                                                   |
| `ingredients`                        | no                     | Active ingredients, separated by `;`                                        |
| `doseText`                           | no                     | Only if the source states a dose; needs a chemical control or an ingredient |
| `source`                             | yes                    | ICAR, SAU, KVK or CIBRC_LABEL                                               |
| `sourceRef`                          | yes                    | The exact reference                                                         |

On the AI screen, Advisory tab, **Knowledge review > Import from CSV**: the file is checked first and nothing is saved; if any row is wrong it lists the lines and imports nothing (all or nothing). Rows that repeat an existing entry (same kind, crop and name) are refused.

## 5. Reviewer checklist (one per entry; tick every line before approving)

- [ ] The source is one of the four and the reference lets me find the passage.
- [ ] I opened the source and the entry matches it (name, symptoms, control).
- [ ] Symptoms are specific enough to tell this problem from similar ones.
- [ ] There is no dose, or the dose is copied exactly from the source.
- [ ] Every recommended ingredient is registered for this crop and use (CIB&RC), and none is banned or restricted in India.
- [ ] The text does not promise a result ("will cure"); it says what the source says.
- [ ] Hindi and Marathi names, if given, are correct local terms.
- [ ] The entry is current: not superseded by a newer ICAR/SAU package or a label change.

Approve only when every box is ticked. Otherwise **reject with a note** saying what to fix; the author corrects and resubmits.

## 6. Keeping it correct

- **Review again** every year, and immediately when a product label, a ban or a state advisory changes. Retire the old entry and add the new one.
- **Questions the system could not answer** become expert cases (Advisory tab > Questions). Answering them shows which entries are missing.
- **Photo identification (UC-254)** is only as good as it is measured. Before relying on it, collect a labelled set of real field photos (at least 30 per problem on each crop, taken in different light, with the true diagnosis confirmed by an agronomist) and record how often the top match is right. Below 60 percent confidence the system always says "ask an expert"; do not lower that bar without this measurement.
- Staff must treat every answer as advice and confirm with a qualified agronomist or the KVK before use. The screen always says so.

## 7. Sign-off record (keep with the franchise's compliance file)

| Date | Entries approved (count or list) | Reviewer name and qualification | Source check done | Signature |
| ---- | -------------------------------- | ------------------------------- | ----------------- | --------- |
|      |                                  |                                 |                   |           |
