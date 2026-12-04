// Starter document templates (SHA-3086). PURE.
//
// A fresh self-hosted install has ZERO documents — nothing to publish,
// nothing to send. These templates are the starting matter: the operator
// imports one as their own DRAFT, edits it, and nothing is visible anywhere
// until they publish. Sean's SHA-2970 ruling put both the MSA and the HIPAA
// BAA in v1, so both ship here; SHA-4501 added the website terms, for the
// case where there is no client to sign at all.
//
// These are EXAMPLES, not legal advice. This repo is public and other MSPs
// will self-host it, so the disclaimer below is surfaced everywhere a
// template appears (the /documents banner, the import flow, the README and
// docs/SELF-HOSTING.md) — an operator must have their own counsel review
// anything they publish.
//
// Bodies use the same {{variable}} syntax src/lib/legal/variables.ts
// renders: MSP tokens fill from MspIdentity, client/signer tokens render as
// neutral prose on the public surface and as real values on a send, and the
// per-template `variables` below become the draft's editable defaults. No
// price, rate or amount is hard-coded in code — the few numeric terms are
// template DEFAULTS the operator edits, stored on their draft.
//
// SHA-5802 / GH #35 REPLACED THE MSA. The default MSA starter is no longer
// the brief ten-section SHA-3086 example written for this repo; it is the
// full Master Service Agreement the author contributed for the purpose,
// in ./standardMsa.ts, de-branded to this file's own token vocabulary. The
// example is gone rather than kept beside it: it was a stub, and keeping a
// stub beside the real agreement is what GH #35 ruled out.
//
// SHA-5853 / GH #42 THEN ADDED A SECOND MSA, and it is worth being precise
// about why that does not reopen GH #35. What #35 forbade was an ambiguous
// DEFAULT — two entries with equal claim to being "the MSA". Sean's #42
// (mail 6066) permits a second BUNDLED msa-kind starter and keeps the one
// above as the labelled default (`isDefault`). What stays singular is not
// the number of starters on the shelf but the number of MSAs an install has
// PUBLISHED at once, which is enforced where publishing happens
// (./authoring.ts's publishWithExclusivity) rather than by shortening this
// array.

import { COASTAL_NETWORKS_MSA_BODY, COASTAL_NETWORKS_MSA_DEFAULTS } from "./coastalNetworksMsa";
import { STANDARD_MSA_BODY, STANDARD_MSA_DEFAULTS } from "./standardMsa";

// SHA-5853 / GH #42 ADDS A SECOND MSA STARTER, and with it a distinction this
// type did not previously have to make: between the name of the ENTRY in this
// registry and the identity of the DOCUMENT importing it creates.
//
// They used to be one string. `slug` was the registry key, the value the
// gallery form posts, AND the slug importTemplateAction gave the new
// document — which is a public URL. That is fine while every starter was
// written for this repo. It stops being fine for a starter contributed by an
// outside firm: GH #42 names its entry "coastal-networks-msa" after the
// contributor, and `title` / `documentSlug` are both HARD-SET into the
// published document by importTemplateAction, where they become the <h1> of
// /legal/{slug}, the PDF cover line, the embed heading and the URL itself,
// with no operator edit anywhere on that path. A self-hosting MSP would have
// published a contract named after a firm that is not them, uncorrectably.
//
// So the two are separate fields with separate rules:
//
//   • `slug`, `galleryLabel` and `description` are OPERATOR-FACING. They name
//     the entry in the import picker, and they may say whose template it is —
//     that is the useful thing to tell an operator choosing one.
//   • `documentSlug` and `title` are the PUBLISHED DOCUMENT's identity. They
//     reach the public surface, so they carry no contributor's brand.
//
// tests/legal/debrand.test.ts is the fence for that split, in both
// directions: the label IS on the picker, and it is NOT reachable from any
// published surface.

export type StarterTemplate = {
  /**
   * Registry id: the key `starterTemplate()` resolves and the value the
   * gallery form posts. NOT the imported document's slug — that is
   * `documentSlug`, and for a contributed template the two differ.
   *
   * Operator-facing, so this may name a contributor.
   */
  slug: string;
  kind: string;
  /**
   * The slug the imported document gets, and therefore its public URL at
   * /legal/{documentSlug}. Fixed at creation (a slug is a public URL) and
   * hard-set by importTemplateAction, so it must already be de-branded.
   *
   * Equal to `slug` for the templates written for this repo; different for a
   * contributed one, whose registry id names its contributor.
   */
  documentSlug: string;
  /**
   * The imported document's title — its <h1>, PDF cover line and embed
   * heading. Must be the name the body's own opening heading gives it
   * (tests/legal/authoring.test.ts pins the two to each other), and must be
   * de-branded for the same reason `documentSlug` must.
   */
  title: string;
  /**
   * What the import picker calls this entry. Operator-facing: unlike
   * `title` it never reaches a published document, so it may name the firm
   * that contributed the template, which is what tells an operator what
   * they are importing.
   */
  galleryLabel: string;
  /** One line in the picker: what this template is for (GH #42 item E). */
  description: string;
  /** Draft defaults for tokens that are neither MSP- nor client-sourced. */
  variables: Record<string, string>;
  bodyMarkdown: string;
  /**
   * The labelled default for its kind. GH #42 keeps the StandardMSA starter
   * the default MSA; a second MSA starter is an alternative, not a
   * replacement. Presentation only — nothing branches on it.
   */
  isDefault?: boolean;
};

export const TEMPLATE_DISCLAIMER =
  "Starter templates are examples to edit, not legal advice. Have your own counsel " +
  "review any document before you publish or send it.";

const BAA_BODY = `## HIPAA Business Associate Agreement

This Business Associate Agreement (the "BAA") is made between **{{client_legal_name}}** (the "Covered Entity") and **{{msp_legal_name}}** of {{msp_address}} (the "Business Associate"), effective as of {{effective_date}}, and supplements the services agreement between the parties.

Capitalised terms used but not defined here have the meanings given in the Health Insurance Portability and Accountability Act of 1996 and its implementing regulations at 45 CFR Parts 160 and 164, each as amended ("HIPAA").

### 1. Permitted Uses and Disclosures

1.1 The Business Associate may use and disclose Protected Health Information ("PHI") only as necessary to perform the services, as permitted by this BAA, or as Required by Law.

1.2 The Business Associate may use PHI for its own proper management and administration, and may disclose it for those purposes where the disclosure is Required by Law or the recipient gives reasonable written assurances of confidentiality and breach notification.

1.3 The Business Associate will not use or disclose PHI in a manner that would violate Subpart E of 45 CFR Part 164 if done by the Covered Entity.

### 2. Safeguards

2.1 The Business Associate will use appropriate administrative, physical and technical safeguards, and will comply with Subpart C of 45 CFR Part 164 (the Security Rule) with respect to electronic PHI, to prevent use or disclosure other than as provided by this BAA.

### 3. Reporting

3.1 The Business Associate will report to the Covered Entity any use or disclosure of PHI not provided for by this BAA of which it becomes aware, including Breaches of Unsecured PHI as required by 45 CFR § 164.410, and any Security Incident of which it becomes aware.

3.2 Breach reports will be made without unreasonable delay and in no case later than {{breach_notice_days}} days after discovery, and will include the information the Covered Entity needs to meet its own notification obligations.

### 4. Subcontractors

4.1 The Business Associate will ensure that any subcontractor that creates, receives, maintains or transmits PHI on its behalf agrees in writing to restrictions and conditions at least as protective as those in this BAA, as required by 45 CFR §§ 164.502(e)(1)(ii) and 164.308(b)(2).

### 5. Individual Rights

5.1 The Business Associate will make PHI in a Designated Record Set available to the Covered Entity as necessary to satisfy obligations under 45 CFR § 164.524 (access), § 164.526 (amendment) and § 164.528 (accounting of disclosures), within reasonable timeframes agreed with the Covered Entity.

### 6. Books and Records

6.1 The Business Associate will make its internal practices, books and records relating to the use and disclosure of PHI available to the Secretary of Health and Human Services for purposes of determining compliance with HIPAA.

### 7. Term and Termination

7.1 This BAA takes effect on the effective date above and continues until the underlying services agreement ends or this BAA is terminated under this section.

7.2 The Covered Entity may terminate this BAA, and the underlying services as they relate to PHI, if the Business Associate materially breaches this BAA and fails to cure within {{cure_period_days}} days of written notice.

7.3 On termination, the Business Associate will return or destroy all PHI it still maintains, if feasible. Where return or destruction is not feasible, the protections of this BAA extend to that PHI for as long as it is maintained, and uses and disclosures are limited to the purposes that make return or destruction infeasible.

### 8. Miscellaneous

8.1 Nothing in this BAA creates rights in third parties. Any ambiguity is resolved to permit compliance with HIPAA. This BAA controls over the services agreement for PHI matters.

### 9. Acceptance

Accepted for the Covered Entity by {{signer_name}} on {{accepted_date}}.

Questions about this BAA go to {{msp_name}} at {{msp_email}}.`;

// SHA-4501. The no-known-client case: a public website where there is no
// signer, no countersignature and no send — continued use IS the acceptance.
//
// Both templates above are bilateral agreements and end "Accepted for the
// Client by {{signer_name}} on {{accepted_date}}", which is exactly wrong
// here: on the public surface those tokens render as "the Client's
// authorized signatory" and "the date of acceptance", describing a signature
// that nobody gives. So this body carries NO signature block. It uses only
// MSP tokens and the generic client wording, which is what makes it read
// correctly on /legal, in the embed and in a PDF download, where the reader
// is whoever happens to be visiting.
//
// It does not replace the MSA: section 5 says so, because an MSP that
// publishes website terms still signs a services agreement with each client,
// and terms that quietly claimed to govern paid services would contradict it.
const WEBSITE_TERMS_BODY = `## Website Terms of Use

These Terms of Use (the "Terms") govern access to and use of the website and related public pages operated by **{{msp_legal_name}}** of {{msp_address}} ("we", "us"). Please read them before using the site.

### 1. Acceptance by Use

1.1 By accessing or continuing to use the site, you agree to these Terms. If you do not agree to them, please stop using the site.

1.2 There is nothing to sign. Your continued use of the site after these Terms, or any later version of them, are published is your acceptance of the version then in force.

1.3 Where you also have a signed agreement with us, that agreement — not these Terms — governs the services it covers. See section 5.

### 2. Who We Are

2.1 The site is operated by {{msp_name}}. Our published contact address for notices about the site is {{msp_email}}, and our website is {{msp_website}}.

### 3. Permitted Use

3.1 You may use the site to read about our services, to contact us, and for any other purpose we make available on it.

3.2 You agree not to attempt to gain unauthorised access to the site or to any system or account connected to it, not to interfere with its availability for others, and not to use automated means to collect information from it in a way that places an unreasonable load on it.

3.3 We may suspend or withdraw all or part of the site at any time, with or without notice. We do not undertake that the site will be available uninterrupted.

### 4. Changes to These Terms

4.1 We may change these Terms. The version published on the site is the version in force, and each version carries the date it took effect.

4.2 Where a change is material, we will publish it at least {{terms_change_notice_days}} days before it takes effect, so that anyone relying on the current version has notice of it.

4.3 Earlier versions remain available on the site so you can see what the Terms said when you used it previously. Your continued use of the site after a change takes effect is your acceptance of the changed Terms.

### 5. Services Are Governed Separately

5.1 These Terms cover the site itself. They are not an offer of services, they do not create a services relationship, and they do not amend any agreement we have signed with you.

5.2 Paid services are governed by the Master Service Agreement, order form, quote or other written agreement between us and the client receiving them. Where those terms and these Terms conflict, those terms control for the services they cover.

5.3 Nothing on the site is a quote or a binding price unless it is in a written agreement or quote signed or confirmed by us.

### 6. Our Content

6.1 The content of the site — text, layout, graphics, logos and the selection and arrangement of them — belongs to us or to our licensors, and is protected by copyright and trade mark law.

6.2 You may read, print and share pages of the site for your own information, including a copy of these Terms. Any other substantial reproduction, republication or commercial use needs our written permission.

6.3 Material you send us through the site — an enquiry, a request or a document — stays yours. You give us permission to use it to respond to you and to provide the services you ask about.

### 7. No Professional Advice

7.1 The site is published for general information. It is not technical, security, legal, tax or compliance advice for any particular situation, and it is not a substitute for advice about your own systems or obligations.

7.2 Do not act on the site's content alone where the decision matters. Ask us, or ask your own adviser.

### 8. No Warranty for the Site

8.1 The site and its content are provided as they are. To the extent the law allows, we give no warranty that the site is accurate, complete, current, uninterrupted or free of error.

8.2 This section is about the SITE. Warranties for services we actually perform are in the agreement that covers those services, and this section does not reduce them.

### 9. Limitation of Liability

9.1 To the extent the law allows, we are not liable for indirect, incidental or consequential loss, or for lost profits, revenue, data or goodwill, arising out of your use of the site.

9.2 Nothing in these Terms limits liability that cannot be limited by law, including liability for death or personal injury caused by negligence, or for fraud.

9.3 Liability for services is governed by the agreement that covers those services, not by this section.

### 10. Links to Other Sites

10.1 The site may link to sites we do not operate. We include a link because it may be useful, not as an endorsement, and we are not responsible for the content or practices of a site we do not control.

### 11. Visitors and Privacy

11.1 We keep a record of visits to the pages on which our published agreements appear — the page, the time, and technical details sent by your browser — so that we can show which version of a document was published when it was read.

11.2 We use that record for that purpose and for the security and operation of the site. We do not sell it. Questions about it go to {{msp_email}}.

### 12. Governing Law

12.1 These Terms are governed by the laws of {{venue}}, and the courts of {{venue}} have jurisdiction over any dispute about them.

### 13. General

13.1 If any part of these Terms is unenforceable, the rest continues to apply.

13.2 These Terms are between you and {{msp_legal_name}}. They give no rights to anybody else.

### 14. Contact

Questions about these Terms, or about anything on the site, go to {{msp_name}} at {{msp_email}}.`;

export const STARTER_TEMPLATES: readonly StarterTemplate[] = [
  {
    slug: "msa",
    kind: "msa",
    documentSlug: "msa",
    // A document's title must be what the document calls itself. This one is
    // the <h1> of /legal/<slug> and the PDF cover line, so if it disagreed
    // with the body's own opening heading a fresh install would publish a
    // contract headed one thing that names itself another in the acceptance
    // clause the client is bound by — and importTemplateAction hard-sets the
    // title, so no operator could correct it. tests/legal/standardMsa.test.ts
    // pins the two to each other for that reason.
    //
    // GH #47 / SHA-5894 renamed this off the retired name held in
    // ./retiredNames.ts — Sean's ruling is that MSA means Master Service
    // Agreement, singular "Service". That module explains why the old name
    // is assembled from fragments and written nowhere, here included.
    // DOCUMENT_KIND_LABELS.msa (../legal/authoringRules.ts) and
    // the <option value="msa"> on /documents/new already said that, so the
    // three now AGREE where they used to differ. They are still three
    // separate values with separate jobs — those two label the KIND, this
    // one names the document — and nothing here should be collapsed into a
    // shared constant on the strength of the strings happening to match.
    //
    // CONSEQUENCE, handled deliberately: this title is now identical to the
    // Coastal starter's (below). The two documents are told apart by slug
    // (`msa` vs `master-service-agreement`) and by galleryLabel, and every
    // operator surface that lists documents prints the slug for that reason
    // — /documents, the /legal index, the /sends/new picker and the
    // publish-confirm prompt. GH #47 §5 forbids changing either slug or
    // retitling Coastal, so the slug is the disambiguator.
    title: "Master Service Agreement",
    galleryLabel: "Master Service Agreement",
    description:
      "The full Master Service Agreement this install ships as its default MSA — term, " +
      "responsibilities, confidentiality, liability and termination.",
    isDefault: true,
    variables: STANDARD_MSA_DEFAULTS,
    bodyMarkdown: STANDARD_MSA_BODY,
  },
  // SHA-5853 / GH #42: a second MSA starter, contributed by an outside firm.
  //
  // It does NOT displace the default above — Sean's #42 asks for a second
  // option in the gallery, not a replacement — and it is the one entry whose
  // registry id and document identity differ. `slug` names the contributor
  // because that is what an operator needs in order to choose between two
  // MSAs; `documentSlug` and `title` are the de-branded identity of the
  // document the import creates, because those reach the public surface.
  //
  // The title is the name the body gives itself in its own opening sentence
  // ("This Master Service Agreement (the 'MSA' or 'Terms')"), which is both
  // what authoring.test.ts requires and the reason it is the right title:
  // the heading a client is shown must match the clause they accept.
  {
    slug: "coastal-networks-msa",
    kind: "msa",
    documentSlug: "master-service-agreement",
    title: "Master Service Agreement",
    galleryLabel: "Coastal Networks MSA",
    description:
      "A contributed alternative MSA, written for an MSP serving dental practices and other " +
      "HIPAA covered entities. Longer and more prescriptive than the default.",
    variables: COASTAL_NETWORKS_MSA_DEFAULTS,
    bodyMarkdown: COASTAL_NETWORKS_MSA_BODY,
  },
  {
    slug: "hipaa-baa",
    kind: "hipaa-baa",
    documentSlug: "hipaa-baa",
    title: "HIPAA Business Associate Agreement",
    galleryLabel: "HIPAA Business Associate Agreement",
    description:
      "The BAA a covered entity signs alongside the services agreement, covering PHI use, " +
      "safeguards, breach reporting and subcontractors.",
    variables: {
      breach_notice_days: "30",
      cure_period_days: "30",
    },
    bodyMarkdown: BAA_BODY,
  },
  {
    slug: "website-terms",
    kind: "website-terms",
    documentSlug: "website-terms",
    title: "Website Terms of Use",
    galleryLabel: "Website Terms of Use",
    description:
      "For the case where there is no client to sign: continued use of the site is the " +
      "acceptance, so this one carries no signature block.",
    variables: {
      // A default to edit, not a rule: the number of days' notice before a
      // material change takes effect.
      terms_change_notice_days: "14",
    },
    bodyMarkdown: WEBSITE_TERMS_BODY,
  },
] as const;

export function starterTemplate(slug: string): StarterTemplate | null {
  return STARTER_TEMPLATES.find((t) => t.slug === slug) ?? null;
}

/**
 * The starters still offerable, given the document slugs an install already
 * has (GH #42 item E).
 *
 * PER DOCUMENT SLUG, which is the whole subtlety now that two starters share
 * the `msa` kind: importing one MSA must not take the other off the shelf,
 * and an already-imported starter must not be offered again because
 * createDocument refuses a duplicate slug and the operator would only get a
 * conflict message. Keyed on `documentSlug` rather than the registry id,
 * because the document slug is the thing that can actually collide.
 *
 * A function here rather than a filter inline on the page so that it can be
 * asserted directly — the page then has no starter logic left in it at all.
 */
export function importableStarters(existingDocumentSlugs: Iterable<string>): StarterTemplate[] {
  const taken = new Set(existingDocumentSlugs);
  return STARTER_TEMPLATES.filter((t) => !taken.has(t.documentSlug));
}
