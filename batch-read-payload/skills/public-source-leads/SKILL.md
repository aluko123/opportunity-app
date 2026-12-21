# Public source leads: skill file (PLACEHOLDER)

> **TODO: placeholder.** Another team is writing the real skill file. Replace this file (or point SKILL_PATH at the real one);
> no code change is needed. The five rules below only keep the pipeline working until then.
>
> Format: sections `## all`, `## kind: <arcgis|socrata|edgar|rss|page_check|agent>` and `## state: <ST>`.
> Only these sections are sent to Claude; this banner is not.

## all

- **Ownership.** Identify ownership from the owner company name or the permit owner. A company, LLC or developer is `Private`.
  A city, county, state, school district or authority is `Public - City`, `Public - County`, `Public - State/Provincial` or `Public`.
  A federal agency is `Public - Federal`. If the record does not say who owns the project, use `null`.
- **Contract type.** Records from public sources do not state the contracting method: use `None Specified`.
- **Status.** A permit that has been issued is `Under Construction` (stage `Contract Award`). A permit application, a rezoning case
  or an announcement is `Planning`.
- **Building use.** Take the building use from the permit type and the work description (for example "Warehouse, Storage S-1" is
  `Warehouse`). Give the primary use rank 1. If the use is not stated, use an empty `categories` list.
- **Source link.** Put the source link, the permit number and the parcel in a `Notes` detail. Put the scope of work in a `Scope` detail.
- **Value.** `projectValue` is the construction cost in whole dollars. Equipment, production contracts, total investment and
  incentives are not construction value: use `null` for those.

## kind: arcgis

- A permit record states an address, a value and a permit type. Use them as given; do not look anything up.

## kind: rss

- A news item rarely states an address or a value. Use `null` rather than guess. The state is in the text, not in a field.

## kind: agent

- These items come from web pages (press releases, procurement notices) that the agent read. The description holds the facts
  the page states; the title is the headline. Use only what they say.
- A press release about a company investment is `Planning` unless it says construction has started.
- A request for qualifications or proposals (RFQ, RFP, CMAR, design-build) is `Planning`; the issuing authority
  (an airport, city or university) is the owner and sets the ownership.
