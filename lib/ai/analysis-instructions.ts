/**
 * Evidence excerpts. Short verbatim excerpts instead of whole sentences keep the output (and so the
 * response time, which is dominated by output tokens) small; the evidence mapper anchors each excerpt
 * to the full source sentence and paragraph, and drops any excerpt that is not found verbatim.
 */
export const QUOTE_RULE = "For every sourceQuote, copy an exact excerpt of 6 to 20 consecutive words from one sentence of the notice that states the finding, character for character (same spelling, numbers and punctuation). Never paraphrase, translate, shorten words, or join text from different sentences. If no sentence supports a finding, omit the finding or put the missing information in unknowns.";

// Rules for the extended analysis fields, shared by every provider so Gemini and OpenRouter
// produce the same structure. Each rule forbids inventing data that the notice does not state.
export const EXTENDED_FIELD_RULES = [
  "Every label is a short human-readable title of 2-6 words in the language of the notice (for example 'Batas akhir proposal'), never a code identifier such as 'proposalDeadline'. Keep each detail under 30 words and do not repeat the same fact in several lists.",
  "overview.subject: the official name of the program or announcement exactly as written in the notice.",
  "overview.summary is always required: two or three sentences saying what the notice offers or announces, to whom, and the main deadline, using only stated facts. overview.category: a one- or two-word category for the notice (for example Grant, Scholarship, Fellowship, Competition, Job vacancy, Circular). overview.audience: who the notice is addressed to, as described in it (use 'Not stated in the source.' only when the notice does not describe its audience at all).",
  "importantDates: include only points in time (dates, months, seasons, times). Put durations and frequencies such as 'eight weeks' or 'twice a week' in keyFacts instead.",
  "importantDates.precision: use 'exact' only when a specific calendar day is written (for example 'February 28, 2027'). Use 'approximate' for wording such as around, about, early, mid, late, sometime, expected, soon, a month without a day, or a season, and set status to 'ambiguous' for those dates. A date written with a specific day, month and year has status 'stated' and precision 'exact'.",
  "announcementType.detail: the kind of document (for example call for proposals, scholarship, competition, job vacancy, circular) and overview.organizer: the issuing organization, both only as stated.",
  "keyFacts: the main claims of the notice (what is offered, to whom, scale, rules), one claim per item.",
  "eligibility: who may apply (status, age, study level, nationality, grades). requirements: documents and materials to submit, one document per item.",
  "teamRequirements: rules about teams (team size, composition, roles, supervisor, one entry per team). Leave empty for individual applications or when the notice says nothing about teams.",
  "submissionSteps: the application procedure in the order the notice gives it (where and how to register, upload, submit, interview, selection stages), one step per item.",
  "costsAndFees: fees the applicant pays and funding rules or restrictions (maximum amounts, budget limits, items that may not be funded, reporting or refund obligations).",
  "actionItems: concrete things the applicant must do, each tied to a requirement, deadline or step that the notice states.",
  "warnings: risks the notice states for the applicant, one per item: disqualification or rejection conditions, sanctions, penalties, repayment obligations, consequences of late or incomplete submissions, and fraud warnings.",
  "benefits: list what participants receive (funding, stipend, prize, facilities, certificate, mentoring) only when the notice states it, each with an exact sourceQuote.",
  "contacts: list every registration link, website, email address, and phone number that is written in the notice. Copy value character for character from the notice. Never construct, guess, or complete a URL, address, or number. Use type 'registration_url' only for a link the notice says is used to apply or register. If none are written, return an empty list.",
  // Opportunity extraction rules (tested in Vertex AI Studio), expressed in this schema's fields. The seven
  // opportunity fields are derived from these after the evidence check (lib/analysis/opportunity-fields.ts).
  "Opportunity fields (program name, organizer, eligibility, registration deadline, required documents, cost, official registration link): use only information explicitly stated in the notice; never use external knowledge or earlier conversations, and never assume, infer or guess a missing detail.",
  "Registration deadline: give the last day to register, apply or submit as an importantDates item whose label names it as the registration or application deadline (for example 'Batas akhir pendaftaran' or 'Application deadline'). Announcement dates, program start dates, event dates and result dates are separate importantDates items with their own labels and are never labelled as the registration deadline. Never add a missing year, month or day; keep originalWording exactly as written.",
  "Cost: state an applicant fee (registration, application or participation fee) as a costsAndFees item whose label names it as a fee. Only when the notice explicitly says that registration or participation is free or without charge, add that statement as a costsAndFees item. If the notice says nothing about cost, do not describe the program as free.",
  "Official registration link: only a URL written in the notice that the notice says is used to register or apply, as a registration_url contact copied character for character; never construct, repair or complete a URL, and never return a Markdown link.",
  "translation: set sourceLanguage to the language of the notice. If the notice is not written in Indonesian, set needed to true and write summary and keyPoints in Bahasa Indonesia, translating only information stated in the notice. Keep names, amounts, links, email addresses, and phone numbers unchanged. Write dates in Indonesian with the same day, month, and year (for example 'February 28, 2027' becomes '28 Februari 2027'), and translate approximate wording faithfully (for example 'late March' becomes 'akhir Maret'). If the notice is already in Indonesian, set needed to false and return an empty summary and an empty keyPoints list.",
].join(" ");

/** System instruction for announcement analysis, shared by every JSON-schema provider (OpenRouter, Groq, Cloudflare). */
export const ANALYSIS_INSTRUCTIONS = [
  "Analyze the supplied public notice for a reader who needs to act on it.",
  "Return only the requested JSON structure. Do not invent facts, dates, eligibility rules, fees, location, organizer, or actions.",
  QUOTE_RULE,
  "For overview.organizer and overview.location, use a concise detail and an exact source excerpt when stated. If missing, use detail 'Not stated in the source.' and an empty sourceQuote.",
  "Use 'Not stated in the source.' for unavailable details. Never infer an organizer, audience, fee, location, or action.",
  EXTENDED_FIELD_RULES,
].join(" ");
