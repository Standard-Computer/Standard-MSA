// The Coastal Networks MSA, the second bundled MSA starter (SHA-5853 / GH #42).
//
// WHERE THIS TEXT CAME FROM. It is the TOKENIZED form of a Managed Service
// Agreement the author contributed to Standard-MSA GH #42 for bundling,
// posted as that issue's first comment (comment 7388712337, 2026-12-03)
// because the body is past GitHub's issue-body size limit. The tokenization
// — every brand-specific party name, public /legal URL and governing-law
// venue replaced by a {{token}} filled from THIS install's own settings
// (./variables.ts) — was done in that comment, not here, and GH #42 records
// that a fill-back of each token to its original literal is byte-identical
// to the verbatim source. The contributing firm's own name, domain and
// state therefore appear nowhere below: a self-hosted install publishes its
// own brand, which tests/legal/debrand.test.ts is the fence for.
//
// IT IS AN EXAMPLE, NOT LEGAL ADVICE — ./templates.ts's TEMPLATE_DISCLAIMER
// is surfaced everywhere this appears, and an operator imports it as a
// DRAFT they edit and publish themselves.
//
// ── WHAT WAS CHANGED, AND NOTHING ELSE ─────────────────────────────────────
//
// TWO classes of change sit on top of the tokenized body, and the value of
// this list is that it is EXHAUSTIVE — the next person to audit the
// transcription reconciles to it rather than wondering whether they found a
// class nobody wrote down. Both are markdown structure; no word of the
// agreement is added, removed, reordered or re-cased by either.
//
// THE DOCUMENT-TITLE HEADING. The body opens with `## Master Service
// Agreement`, which the source does not have. The source opens straight
// into "This Master Service Agreement (the "MSA" or "Terms") is by and
// between …", so the four words in that heading are the name the agreement
// gives itself in its own first sentence — not a title invented here.
//
// It is required rather than cosmetic: tests/legal/authoring.test.ts holds
// every starter to `bodyMarkdown`'s first line being `## {title}`, because
// ./templates.ts's title is hard-set into the published document as its
// <h1> and PDF cover line and an operator cannot correct it, so a body that
// named itself something else would publish a contract headed one thing and
// self-described as another in the clause the client accepts. The heading
// and ./templates.ts's `title` are therefore the same string by
// construction, and the transcription test below pins that.
//
// THE MARKDOWN SECTION HEADINGS, no words added, removed or re-cased.
// The source carries ZERO markdown headings: its thirty sections are plain
// text lines opening "N." and tests/legal/authoring.test.ts holds every
// starter to rendering an <h2>, because the page prints the document title
// as its own h1 and a body with no heading at all is an unnavigable wall at
// 62k characters. So each of §1 … §30 becomes `## {n}. {TITLE}` on its own
// line. The step is NOT a blanket prefix, and two things make that so:
//
//   • Only FOUR of the thirty — §1, §2, §7 and §30 — are standalone labels
//     in the source. The other twenty-six run the clause text onto the same
//     line as the section title (§8 is 2,484 characters on one line, §25 is
//     2,077), so prefixing in place would promote an entire clause to a
//     heading. Those lines are SPLIT: the title sentence, which already
//     ends in "." in the source, becomes the heading, and the rest of the
//     line follows verbatim as the section's first paragraph. No title is
//     invented, reworded, re-cased or re-punctuated, and the run of spaces
//     that separated the two on one line is what the split consumes.
//
//   • FOUR lines that look like section numbers are not. The "1." "2." "3."
//     "4." carve-out items of §2.4 ("is or becomes generally known…", "was
//     known to the Receiving Party…", "is received from a third-party…",
//     "was independently developed…") open lowercase and are list items
//     inside §2. They stay a markdown ordered list. Promoting them would
//     also have produced a second, duplicate "## 1." heading.
//
// Sub-clauses (1.1, 23.1, …) stay paragraphs: none of them is a standalone
// label in the source, so none is promoted to `###`.
//
// ── ODDITIES IN THE SOURCE, LEFT ALONE ON PURPOSE (GH #42) ─────────────────
//
//   • The numbering skips 1.6 — 1.5 is followed by 1.7.
//   • §2.2 says the MSP "primarily serves dental practices and other
//     Covered Entities under HIPAA." That is this template's own text, not
//     a brand leak, and not a token.
//   • {{msp_legal_url}} replaces a document-specific "…/msa" URL with the
//     install's public /legal URL. That is the token this renderer has;
//     there is no per-document-URL token to invent one of.
//   • "the State of {{venue}}" reads oddly where an install's venue is a
//     county. It is the same token the default MSA starter uses, and a
//     state-only token is not ours to add to a transcription.
//   • Where {{msp_legal_name}} is unset its fallback renders "{name} dba
//     {name}". That is ./variables.ts's documented behaviour, unchanged.
//   • Time periods — sixty (60) days, thirty (30) days, three (3) business
//     days and the rest — stay literals: they are not amounts, rates or
//     multipliers, and authoring.test.ts's prose bar does not reach them.
//   • The spelled-out words beside the numeric tokens ("fifty percent
//     ({{covered_person_liquidated_damages_percent}}%)", "One Million
//     Dollars ({{client_insurance_minimum}})") are already in the body as
//     the author sent it, and are left as received.
//
// The transcription is pinned by tests/legal/coastalNetworksMsa.test.ts
// against tests/legal/fixtures/coastal-networks-msa-tokenized.md, which is
// the comment's body byte-for-byte: that test names each of the thirty
// promoted lines as data and proves nothing else moved.

/**
 * Draft defaults for the four numeric commercial terms in the body.
 *
 * One MSP's support pre-approval threshold, insurance minimum and
 * liquidated-damages percentages are not the next installer's, and
 * tests/legal/authoring.test.ts holds every starter to the company bar of no
 * hard-coded amount, rate or multiplier in template prose. Each is a
 * {{token}} carrying the SOURCE DOCUMENT's own figure as its draft default,
 * so an operator who changes nothing publishes the same terms.
 *
 * `as const satisfies` rather than an annotation, as ./standardMsa.ts does:
 * these are an installer's commercial terms and this export is the only
 * handle on them, so they are frozen at the type level.
 */
export const COASTAL_NETWORKS_MSA_DEFAULTS = {
  /** §1.5 — vendor/OEM support cost above which MSP asks first. */
  vendor_support_preapproval_threshold: "$100",
  /** §18 — Client's general-liability minimum, "One Million Dollars (…)". */
  client_insurance_minimum: "$1,000,000",
  /** §8 — "fifty percent (…%) of the annualized base salary". */
  covered_person_liquidated_damages_percent: "50",
  /** §26 — "fifty percent (…%) of its voting equity". */
  change_of_control_voting_equity_percent: "50",
} as const satisfies Record<string, string>;

export const COASTAL_NETWORKS_MSA_BODY = `## Master Service Agreement

This Master Service Agreement (the “MSA” or “Terms”) is by and between {{msp_legal_name}} dba {{msp_name}} (“MSP”) and the client identified in the applicable SOW (“Client”) (each a “Party” and collectively the “Parties”), and governs Client’s purchase from MSP of services (“Services”) and licenses for software, hardware, support and maintenance services, and/or subscription services (“Products”). Client engages MSP to provide the Services and Products set forth in one or more written or electronic statements of work or work orders executed by the Parties (each, a “SOW”) (such Services and Products, each a “Requested Service” and collectively the “Requested Services”). No Product or Service will be provided under these Terms without an executed SOW. Each SOW is incorporated into and made subject to these Terms; provided that, in the event of any conflict, the SOW will prevail. “Effective Date” means the effective date set forth in the applicable SOW or, if none is set forth, the date on which the applicable SOW is fully executed by both Parties, as indicated in its signature block.

These Terms may be updated by MSP in accordance with Section 21 (Amendment). Non-material updates may be made by MSP by posting the updated version at {{msp_legal_url}} and providing Client with written notice. Material changes require a signed writing by both Parties, as further described in Section 21. Client is encouraged to review the Terms at the above URL periodically. MSP’s written notice of any non-material update will specify the effective date. If Client does not agree to a non-material update, Client may notify MSP in writing, and either Party may exercise its termination rights under the applicable SOW.


## 1. GENERAL REQUIREMENTS & CONDITIONS.

1.1          System.  For the purposes of these Terms, “System” means, collectively, any computer network, computer system, peripheral or device that is tracked using MSP’s Remote Monitoring and Management tool.  To avoid a delay or negative impact on our provision of the Requested Services, during the term of each Requested Service, Client agrees to refrain from modifying or moving the System, or installing software on the System, unless MSP expressly authorizes such activity in writing in advance. MSP will not be held responsible or liable for any modification or change made to the System by Client without authorization.

1.2          Maintenance; Updates.  If patches and other software-related maintenance updates (“Update(s)”) are provided under the Requested Services, MSP will install the Updates only if MSP has determined, in its reasonable discretion, that the Updates will be compatible with the configuration of the System and materially beneficial to the features or functionality of the affected software or hardware.  MSP will not be responsible for any downtime or losses arising from or related to the installation or use of any Update, provided that the Update was installed in accordance with the manufacturer or applicable vendor’s instructions.

1.3          Third-Party Service Providers.  “Third-Party Service Providers” means Services provided by an entity or a Party other than the MSP in fulfillment of the Requested Services requirements by whose terms and conditions MSP and/or Client may be legally bound.

Client’s right to use services provided by Third-Party Service Providers (“Third-Party Services”) is subject to Client’s understanding of, compliance with and consent to these Terms and of any Third-Party agreements, which MSP does not have authority to vary, alter or amend.

Therefore, MSP may utilize a Third-Party Service Provider in its discretion to provide the Services in accordance with these Terms.  A Third-Party Service Provider or Third-Party Product Vendor (defined in Section 1.4) may require the MSP to sign a contract with it for its services or products (each, a “Third-Party Contract”), and the terms of the Third-Party Contract may impose conditions and requirements upon Client.  Access to the terms and conditions of any such Third-Party Contract(s) will be provided to Client or appear on our website which identifies the Third-Party Service Provider and a link to its terms and conditions or EULA.  Client hereby agrees to review the terms and conditions of all Third-Party Contracts, and consent to those terms and conditions which Client has consented MSP to contract upon its behalf.

The links are being provided as a courtesy, Client should monitor the links for the 3rd Party Providers to determine if they have the most current Terms and Conditions.

1.4          Third-Party Product Vendors. “Third-Party Product Vendors” means software, machinery, equipment, services, and/or products inclusive of component parts purchased from vendors in fulfillment of the Requested Services.

MSP will use reasonable efforts to assign, transfer and facilitate all warranties (if any) for the Third-Party Product Vendor to Client, but will have no liability whatsoever for the quality, functionality or operability of any Third-Party Products, and MSP will not be held liable as an insurer or guarantor of the performance, downtime or usefulness of any Third-Party Product.  Where applicable, a Third-Party Product Vendor may require the MSP to enter into a Third-Party Contract (as defined in Section 1.3), which may impose certain conditions and requirements upon Client.  Client hereby agrees to review all Third-Party terms and conditions, which shall be hyperlinked and available to Client via an appendix to the SOW, and consents to those Third-Party terms and conditions which Client has consented MSP to contract upon its behalf.  The link to the Third-Party Product Vendor’s terms and conditions can be found at our website and/or in the Requested Services.

1.5          Third-Party Products.  Unless otherwise stated in Requested Services, all hardware, software, peripherals or accessories purchased through MSP (“Third-Party Products”) are nonrefundable once the applicable Requested Services is placed in our queue for delivery.  Unless otherwise expressly stated in the applicable Third-Party Product Vendor’s terms and conditions of the Third Party Products, all Third-Party Products are provided “as is” and without any warranty whatsoever as between MSP and Client (including but not limited to implied warranties). If, in MSP’s sole discretion, a hardware or software issue requires vendor or OEM support, MSP may contact the vendor or OEM (as applicable) on Client’s behalf and pass through to Client all fees and costs incurred in connection with that process.  If such fees or costs are anticipated in advance or exceed {{vendor_support_preapproval_threshold}}, MSP will obtain Client permission before incurring such expenses on behalf of Client, unless exigent circumstances require MSP, in MSP’s sole discretion, to proceed otherwise without Client’s prior permission. Notwithstanding the foregoing, Client acknowledges and agrees that, in order for the MSP to provide uninterrupted services and support under this Agreement, it is the Client’s sole responsibility to maintain valid and current maintenance agreements with all software vendors providing software covered under these Terms or any SOW. The Client must renew and pay for these maintenance agreements to ensure uninterrupted support. The MSP is not liable for service disruptions or delays caused by the Client's failure to maintain these agreements. If a maintenance agreement lapses or a vendor discontinues support, the Client must notify the MSP, and the MSP is not obligated to continue support until a valid agreement is reinstated. The Client will cooperate with the MSP to resolve any issues arising from lapsing agreements.

1.7          Subcontractors.  “Subcontractors” means third-party to whom MSP contracts to provide specified services to complete the services indicated in the applicable Requested Services.

1.8          Conditions of Service.  Client System is eligible for provision of MSP’s Services as outlined in the Requested Services of the SOW, provided the System is in good condition and MSP’s serviceability requirements and site environmental conditions are met:

1.8.1        Client shall provide adequate workspace, heat, light, air conditioning, ventilation, electric current and outlets, internet and remote access for use by MSP’s representatives.
1.8.2        MSP’s representatives shall have, and Client shall provide full access to the System in order to affect the necessary monitoring and/or supplemental services.
1.8.3        MSP reserves the right to suspend or terminate these Terms, any SOW, or any Requested Services, in its sole discretion, if conditions at the service site pose a health or safety threat to any of MSP’s representatives.

It is the responsibility of Client to promptly notify MSP of any events/incidents that may impact the services defined within these Terms and/or any supplemental service needs.

MSP shall provide services as defined in the Requested Services during MSP’s regular business hours, unless otherwise specified in any subsequent SOW, or other contract documents, and in accordance with MSP’s IT Service policies then in effect.
Client agrees that Client will inform MSP, prior to, Client making any modification, installation, or service performed on the System by individuals not employed or contracted by MSP in order to assist MSP in providing an efficient and effective System support response. Client will be billed the full cost, at MSP’s hourly rate, to remediate and restore the Systems and/or Services to a state prior to change.

Only Authorized Contacts will be eligible to access and service Client System.  Any unauthorized access or service conducted on the System without the explicit consent of MSP, which results in negative System performance, will not be covered by the monthly plan fee as documented in the Requested Services and will be billed according to MSP’s labor rates as outlined in the Requested Services or subsequent SOW.

MSP shall be obligated to provide service only at (a) the Service Site(s) as identified in the Requested Services; and (b) Client Systems as identified which is defined as Client covered devices in the Remote Monitoring Management (“RMM”) platform.  If Client desires to relocate, add or remove locations, Client shall give appropriate notice to MSP of Client’s intention to relocate sixty (60) days in advance.  MSP reserves the right to renegotiate service terms with respect to any relocation and/or addition of locations by Client.  Such right includes the right to refuse service at the relocation and/or new site.

1.9          Service Limitations. In addition to other limitations and conditions set forth in these Terms, the following service and support limitations are expressed:
1.9.1        Cost of consumables, replacement parts, hardware, software, network upgrades and associated services are outside the scope of these Terms.  MSP will provide consultative specification, sourcing guidance, and/or time and material/project offerings.
1.9.2        MSP shall not be liable for any unauthorized modification or change made to the System by Client or a third party without MSP’s prior written consent. To the extent such unauthorized modification or change causes issues or failures to the System, Client will be billed the full cost to restore the System to its original state.

1.10         Notice of Critical Deficiencies of Client’s System. During the course of the provision of Requested Services, MSP may identify critical deficiencies or vulnerabilities in the Client’s System(s) and make recommendations (such as additional services or products) to correct such critical deficiencies (“Critical Recommendations”) in order for the MSP to provide the Requested Services in accordance with a SOW. To the extent Client refuses to implement Critical Recommendations, or elects to terminate any Services and/or Products related to critical deficiencies or vulnerabilities and/or Critical Recommendations, Client acknowledges and agrees that the critical deficiencies and vulnerabilities, failure to promptly implement or maintain the Critical Recommendations, and/or termination of any Services and/or Products related to critical deficiencies or vulnerabilities and/or Critical Recommendations may (a) expose the Client’s System(s) to significant risk, including, without limitation, security breaches, data loss, system outages, or non-compliance with applicable laws and regulations; (b) adversely affect Client’s System and/or MSP’s ability to provide the Services and Products; (c) warrant MSP to terminate, suspend, or modify some or all of the Requested Services in its sole discretion; or (d) cause other adverse consequences, costs, and/or damages to Client, MSP, or other third parties. As a condition to continue receiving MSP’s services in the event of a Critical Recommendation, MSP may require Client to execute a written waiver letter of such Critical Recommendations to the extent Client fails or refuses to implement such Critical Recommendations.  In the event that Client fails or refuses to implement the Critical Recommendations, terminates any Services and/or Products related to critical deficiencies or vulnerabilities and/or Critical Recommendations, or if any critical deficiencies result in an adverse consequence prior to the implementation of Critical Recommendations, Client acknowledges and agrees to the following: MSP shall not be responsible for (i) damage to or compromise of Client’s System; (ii) MSP’s ability (or lack thereof) to provide the Requested Services in accordance with any SOW or these Terms; or (iii) any losses, damages, claims, or costs that directly or indirectly arise out of or result from such critical deficiencies and/or Client’s failure to promptly implement Critical Recommendations or otherwise comply with this Section 1.10. Client agrees to protect, defend, indemnify, release, and hold harmless MSP and its subcontractors, employees, directors, managers, shareholders, members, affiliates, agents, representatives, and related parties from and against any and all claims, lawsuits, damages, costs, fees, losses, or liabilities (including reasonable attorneys' fees), including with respect to third-party claims, lawsuits, damages, costs, fees, losses, or liabilities (including reasonable attorneys' fees), which relate in any way to Client’s failure to comply with this Section 1.10.

1.11         Onboarding Process. Client acknowledges and agrees that MSP shall have no responsibility for any deficiencies in the current operating systems and infrastructure unless and until MSP has had a reasonable opportunity to conduct a thorough review of the current system and to provide Client with its recommendations, and Client has accepted and implemented such recommendations.

1.12         Offboarding Process. In the event of termination of the Requested Services, any SOW, and/or these Terms by either Party, MSP will make reasonable accommodations to transfer Client’s account to Client or Client’s new managed service provider or other authorized agent (the “Onboarding Provider”). Client shall indemnify and hold harmless MSP, its Subcontractors and their respective directors, officers, employees, consultants and agents for any claims or losses resulting from the activities of Client or the Onboarding Provider during the transition period from MSP to the Onboarding Provider, inclusive of when Client obtains access to all super administrator accounts of their infrastructure. Transfer will require that Client’s account be fully paid at time of transfer inclusive of any offboarding charges. MSP will have no obligation to store or maintain Client’s data in MSP’s possession or control beyond thirty (30) calendar days following the termination of the applicable Requested Services.

1.13         Network Devices, Hardware and Systems: MSP shall only be responsible for providing Services to network devices, hardware and Systems identified by the Client and MSP and set forth in the latest Requested Services and covered by RMM. MSP may, in its sole discretion, deny requests to add devices, hardware or systems. The Client shall bear the responsibility to isolate and protect the System by not allowing additional devices, hardware or system on the System unless approved by MSP.  MSP shall have no responsibility for any devices, hardware or systems or damage resulting therefrom that are added to the System without MSP’s approval. MSP shall have the right to immediately terminate this MSA or any SOW if devices, hardware or systems are added without their approval. If Client obtains new devices, hardware, or systems and wishes to request that MSP’s Services extend to them, such extension shall not take effect unless and until MSP approves the addition and the device is onboarded to the RMM platform in accordance with the applicable SOW. Additions and removals of devices, hardware, or systems processed through MSP’s onboarding/offboarding procedure do not require a separate written SOW amendment. MSP reserves the right to deny any requests for additional services and/or additional hardware/systems for any reason in its sole discretion.

1.14         Authorized Contact(s).  Client understands and agrees that MSP will be entitled to rely on any directions or consent provided to MSP by any of the Client’s authorized contacts (“Authorized Contacts”), as indicated in an applicable SOW.  If no Authorized Contact is identified in an applicable SOW, then the Authorized Contact will be the person(s) who signed the applicable SOW.  If Client desires to change the Authorized Contact(s), Client shall notify MSP of such changes in writing which, unless exigent circumstances are stated in the notice, will take effect three (3) business days thereafter.

1.15         Shared Administrator Credentials. If Client shares server, network, or software application administrative credentials, MSP will not be held legally liable or responsible for any outages, errors, breaches, data loss and misconfiguration, since multiple administrators from different companies jeopardize the integrity of the support outlined in these Terms.
## 2. CONFIDENTIALITY AND NON-DISCLOSURE.

2.1          Definition of Confidential Information. As used herein, “Confidential Information” means all confidential information disclosed by a Party (“Disclosing Party”) to the other Party (“Receiving Party”), in any format whether oral, written, electronic, or other, that is designated as confidential.

2.2          Client Confidential Information shall include any personally identifiable information or protected health information of Client employees, Client customers, and all data, information and materials submitted by or on behalf of Client to MSP or processed, stored or accessed by MSP in connection with the Requested Services (“Client Data”). Client acknowledges and agrees that these Terms do not constitute a Business Associate Agreement (“BAA”) as that term is defined in the Health Insurance Portability and Accountability Act (HIPAA; Pub.L. 104–191, 110 Stat. 1936, enacted August 21, 1996 and as amended). Because MSP primarily serves dental practices and other Covered Entities under HIPAA, a separate standalone BAA is always required and is executed between the Parties concurrent with or prior to the applicable SOW. Client acknowledges and agrees that Third-Party Service Providers (defined in Section 1.3 above) and Third-Party Product Vendors (defined in Section 1.4 above) are not parties to any SOW, these Terms, or the BAA, unless specifically agreed in writing, and Client is solely responsible for obtaining any required BAA directly with such Third-Party Service Providers or Third-Party Product Vendors. Furthermore, Client hereby agrees to defend, indemnify and hold harmless MSP and any affiliated company, and MSP’s respective present and former shareholders, members, officers, directors and employees and its attorneys and agents, and MSP’s predecessors, successors, insurers, assigns, heirs, executors and administrators (collectively referred to as the "Indemnitee"), from and against any and all claims, demands, causes of action, actions, judgments, liabilities, losses, costs and expenses, including attorneys' fees and costs, as they occur, brought against, imposed upon, or incurred or suffered by, the Indemnitee which in any way relate to (i) the failure of Client to comply with these Terms in proper handling of protected health information, or (ii) the absence of any necessary BAA.

2.3          Confidential Information of each Party shall include the terms and conditions of these Terms and all Requested Services as well as business and marketing plans, technology and technical information, products, services, product plans and designs, trade secrets, and business processes disclosed by such Party.

2.4          Confidential Information (other than Client Data) shall not include any information that:

1. is or becomes generally known to the public without breach of any obligation owed to the Disclosing Party,
2. was known to the Receiving Party prior to its disclosure by the Disclosing Party without breach of any obligation owed to the Disclosing Party,
3. is received from a third-party without breach of any obligation owed to the Disclosing Party, or
4. was independently developed by the Receiving Party without use of any Confidential Information.

               2.5           Protection of Confidential Information. The Receiving Party shall:

(a) protect and safeguard the confidentiality of all Confidential Information with at least the same degree of care as the Receiving Party would protect its own Confidential Information, but in no event with less than a commercially reasonable degree of care,

(b) not use any Confidential Information of the Disclosing Party for any purpose outside the scope of these Terms or otherwise in any manner to the Disclosing Party’s detriment, and

(c)   except as otherwise authorized by the Disclosing Party in writing, limit access to Confidential Information of the Disclosing Party to those of its and its affiliates’ employees, subcontractors and agents who need such access for purposes consistent with these Terms.

2.6          Non-disclosure.  Neither Party shall disclose these Terms or any Requested Services to any third-party other than its affiliates, legal counsel, and accountants without the other Party’s prior written consent.

2.7          Compelled Disclosure. The Receiving Party may disclose Confidential Information of the Disclosing Party if it is compelled by law to do so, provided the Receiving Party gives the Disclosing Party prior notice of such compelled disclosure (to the extent legally permitted) and reasonable assistance, at the Disclosing Party's cost, if the Disclosing Party wishes to contest the disclosure.

If the Receiving Party is compelled by law to disclose the Disclosing Party’s Confidential Information as part of a civil proceeding to which the Disclosing Party is a Party, and the Disclosing Party is not contesting the disclosure, the Disclosing Party will reimburse the Receiving Party for its reasonable cost of compiling and providing secure access to such Confidential Information.

2.8          Return or Destruction of Confidential Information. Upon request, each Party agrees to promptly return the other Party’s Confidential Information in its possession, custody or control, or to certify the deletion or destruction of Confidential Information; provided, however, that the Receiving Party may retain a copy of any Confidential Information to the extent (a) required by applicable law or (b) it would be unreasonably burdensome to destroy.  In the event that return, or destruction of Confidential Information is unduly burdensome, or not feasible, the Parties shall extend the protections of these Terms to the retained Confidential Information.

## 3. PROVISION OF MATERIALS AND SERVICES TO MSP.

Client agrees to timely furnish, at Client’s own expense, all personnel, all necessary computer hardware, software and related materials and appropriate and safe workspaces for purposes of MSP or its subcontractors performing the Services.  Client will also provide MSP or its subcontractors with access to all information, passwords and facilities requested by MSP that is necessary for MSP or its subcontractors to perform the Services.  Access may be denied for any reason at any time; however, if access to information, passwords or facilities is denied, Client understands that MSP or its subcontractors may be unable to perform their duties adequately, and if such a situation should exist, Client will hold MSP harmless.

## 4. RESPONSIBILITY FOR EQUIPMENT.

Client acknowledges that from time to time (a) MSP may identify additional items that need to be purchased by Client, and (b) changes in Client system may be required in order for MSP to meet Client requirements.  In connection therewith, Client agrees to work in good faith with MSP to effectuate such purchases or changes, and such changes shall be set forth in a new SOW for Requested Services.  If MSP is required to purchase any assets, including computer hardware and/or software, in connection with MSP providing the Services, all such assets will remain the sole property of MSP, except those assets sold by MSP to Client or procured by MSP on Client’s behalf shall be the sole property of Client.  Client will take such reasonable precautions to ensure the quality, completeness and workmanship of any item or equipment or hardware furnished by Client, and for ensuring that the materials provided to MSP or its subcontractors do not infringe or violate the rights of any third-party.  Unless otherwise specified in the applicable SOW, MSP does not provide any type of backup of Client data. Client will maintain adequate backup for all data and other items furnished to MSP.

Client is responsible for any failure or malfunction of electrical or telecommunications infrastructure or services that causes damage to MSP’s products or services, and MSP disclaims all responsibility for any resulting loss, including loss of data.

## 5. CLIENT DATA OWNERSHIP AND RESPONSIBILITY.

Client shall bear sole responsibility for the accuracy, quality, integrity, legality, reliability, appropriateness, and intellectual property ownership or right to use of any data, information or material submitted by Client to MSP.

## 6. INTELLECTUAL PROPERTY.

MSP retains all intellectual property rights in and to any property invented or composed in the course of or incident to MSP’s performance of these Terms or the Requested Services, as well as any software, materials, or methods created prior to or after conclusion of MSP’s Services (“Intellectual Property”). Client acquires no right or interest in or to any such Intellectual Property, by virtue of these Terms or the Services performed under these Terms by MSP, other than the limited license granted in Section 7.

6.1          Client may only use and disclose Intellectual Property in accordance with the terms of these Terms and applicable Requested Services. MSP reserves all rights in and to the Intellectual Property not expressly granted in these Terms.  Client may not disassemble or reverse engineer any Intellectual Property or decompile or otherwise attempt to derive any software source code within the Intellectual Property from executable code, except to the extent expressly permitted by applicable law despite this limitation or provide a third-party with the results of any functional evaluation, or benchmarking or performance tests on the Intellectual Property, without MSP’s prior written approval.  Except as expressly authorized in these Terms or any Requested Services, Client may not (a) distribute the Intellectual Property to any third-party (whether by rental, lease, sublicense or other transfer), or (b) operate the Intellectual Property in an outsourcing or MSP business to process the data of third parties.  Additional usage restrictions may apply to certain third-party files or programs embedded in the Intellectual Property.
## 7. LICENSE AGREEMENTS.

7.1            License. Subject to these Terms, MSP grants Client a perpetual, non-exclusive, non-transferable license to use all programming, documentation, reports, and any other product provided as part of the Services solely for Client’s own internal use and for no other purpose without MSP’s prior written consent.  At all times, all software on the System must be genuine and licensed, and Client agrees to provide MSP with proof of such licensing upon its request.  If MSP requires Client to implement certain minimum hardware or software requirements (“Minimum Requirements”), Client agrees to do so as an ongoing requirement of MSP providing its Services to Client.

7.2            Software Installation or Replication.  If MSP is required to install or replicate Client software as part of the Services, Client will independently verify that all such software is properly licensed.  Client’s act of providing any software to MSP will be deemed Client’s affirmative acknowledgement to MSP that Client has a valid license that permits MSP to perform the Services related thereto.  In addition, Client is solely responsible for monitoring Client equipment for the installation of unlicensed software.  Client will indemnify, defend, and hold harmless MSP against any and all losses, costs, liabilities, damages and expenses MSP may incur (including reasonable attorney’s fees and disbursements) related to any Client materials that infringe upon any intellectual property rights of third parties, or any breach of this Section by Client.

7.3            Pre-Existing License Agreements.  Any software Product provided to Client by MSP as a reseller for a third-party, which is licensed to Client under a separate software license agreement with such third-party, will continue to be governed by the third-party license agreement.

7.4          EULA.  Portions of the Services may require Client to accept the terms of one or more third-party end user license agreements (“EULAs”).  If the acceptance of a EULA is required to provide the Services to Client, then Client hereby appoints MSP as its limited agent to accept the EULA on Client’s behalf, and MSP will make the applicable EULA terms available to Client by link in the applicable SOW or upon request.  EULAs may contain service levels, warranties and/or liability limitations that are different than those contained in these Terms.  Client agrees to be bound by the terms of such EULAs, Client’s use of the applicable Product or Service shall constitute its acceptance thereof, and Client will look only to the applicable third-party provider for the enforcement of the terms of such EULAs.  If, while providing the Services, MSP is required to comply with a third-party EULA and the third-party EULA is modified or amended, MSP reserves the right, subject to Section 21, to modify or amend any applicable Requested Services with Client to ensure its continued compliance with the terms of the third-party EULA.  Client agrees to defend, hold harmless and indemnify MSP against Client’s violation of any of the terms and conditions included in the subject EULA.

## 8. MSP’S EMPLOYEES, AGENTS OR SUBCONTRACTORS.

Client acknowledges that MSP has incurred substantial recruitment, screening, training, and administrative expenses with respect to its employees and independent subcontractors who provide Services to Client (each, a “Covered Person”). To the extent permitted by applicable law, during the term of any Requested Services and for one (1) year after the termination or expiration of the last Requested Services (the “Restricted Period”), Client shall not, directly or indirectly, hire, engage, or contract with any Covered Person who communicated with and/or worked on any Service for Client during the twelve (12) months preceding such hire or engagement, without MSP’s prior written consent. The foregoing shall not apply to (a) the hiring of any individual who responds to a general solicitation or advertisement not specifically directed at MSP personnel, or (b) any individual whose employment or engagement with MSP ended at least six (6) months before Client first contacted such individual regarding employment or engagement. Client and MSP mutually acknowledge and agree that the damages MSP would suffer from a breach of this Section 8, including lost revenue, recruitment and replacement costs, training costs, and disruption to service delivery, would be difficult to ascertain with certainty as of the Effective Date. Accordingly, in the event of a breach of this Section 8, Client shall pay to MSP, as liquidated damages and not as a penalty, an amount equal to fifty percent ({{covered_person_liquidated_damages_percent}}%) of the annualized base salary or contract compensation paid by MSP to the applicable Covered Person as of the date of such Covered Person’s separation from MSP (or, if the Covered Person was employed or engaged by MSP for less than twelve (12) months, such compensation annualized). The Parties agree that this amount is a reasonable pre-estimate of MSP’s probable loss, is proportionate to the value of the applicable Covered Person to MSP, and reflects customary recruitment, replacement, and training costs within the managed services industry. Payment of such liquidated damages shall be MSP’s sole and exclusive monetary remedy for a breach of this Section 8 with respect to the applicable Covered Person; provided, however, that nothing in this Section 8 shall limit MSP’s right to seek injunctive or other equitable relief to prevent an actual or threatened breach of this Section 8.

## 9. WARRANTY.

MSP warrants that the Services will be performed by qualified personnel and in a manner consistent with commercial industry standards for similar services.  MSP does not make any warranty with respect to Third-Party Products, and Client must look to warranties (if any) from the Third-Party Product Vendor with respect to such Third-Party Products.  The warranties described in this Section 9 shall be deemed null and void to the extent an applicable Requested Service is (i) altered, modified or repaired by persons other than MSP, including, without limitation, the installation of any attachments, features, or devices not supplied or approved by MSP; (ii) misused, abused, or not operated in accordance with the specifications of MSP or the applicable manufacturer or creator of the hardware or product; or (iii) subjected to improper site preparation or maintenance by persons other than MSP or persons approved or designated by MSP. MSP does not guarantee or promise any cost savings, profits, or returns on investment, and does not guarantee against any delay in delivery or performance, including delays caused by supply-chain delays or disruptions.

## 10. SOFTWARE HARDWARE & SECURITY.

Client understands and agrees that data loss or network failures may occur, whether or not foreseeable.  Therefore, Client must maintain proper security for Client System including but not limited to software and hardware updates that are made available by the manufacturer.  Client agrees to promptly apply all necessary software and hardware updates and, at all times, comply with all applicable national, industry, regulatory, and security standards, policies, and procedures to which Client is or may be subject (“Applicable Standards”).

## 11. CLIENT CYBER SECURITY.

MSP provides the cyber security and threat monitoring services expressly identified in the applicable SOW (e.g., proactive monitoring and alerting, endpoint protection, firewall management), on a best-efforts basis as further described therein. Such services do not constitute comprehensive internet security monitoring, cyber terrorism monitoring, or guaranteed cyber threat detection, and MSP does not warrant that they will detect, prevent, or mitigate every cyber threat.  As cyber threats are always evolving, it is strongly recommended that Client engage the services of a cyber protection third-party vendor to independently monitor the cyber controls and cyber activities in Client’s System in addition to the services provided by MSP.

## 12. REGULATORY COMPLIANCE.

Client must disclose to MSP all Applicable Standards.  Client acknowledges and agrees that the Requested Services alone will not achieve compliance with Applicable Standards without the Client taking additional action to ensure compliance. Client is solely responsible for reviewing their operations with qualified legal counsel or advisors to determine its Applicable Standards. Client acknowledges that MSP does not provide any legal, regulatory, or similar compliance services or solutions, and the Requested Services provided by MSP are solely limited to those indicated in the SOW or any subsequent SOW’s. MSP will review the Applicable Standards identified and supplied by Client to MSP and will expressly accept or deny MSP’s ability to comply with such Applicable Standards in the applicable SOW.  Client is solely responsible for ensuring that its materials or other information do not constitute or contain any data subject to Applicable Standards that MSP has not expressly accepted in the applicable SOW (“Prohibited Data”).

## 13. UNAUTHORIZED INFORMATION TRANSFER.

In no event shall MSP or its subcontractors, whether under these Terms, a Requested Service, or any SOW, be liable in contract, tort, third-party liability, breach of statutory duty or otherwise, or with respect to any direct, indirect or consequential losses or expenses, including without limitation loss of anticipated profits, company shut-down, third-party loss or injury, any loss because of data breach or other form of cyberattack, any loss of personally identifiable or protected information, goodwill, use, market reputation, business receipts or contracts or commercial opportunities, whether or not foreseeable, if Client's data or Systems are breached because of the distribution of and Client’s response to, unsolicited email, direct mail, facsimiles, unsolicited text messages, voice calls, telemarketing or because of the collection of information by means of any form of electronic malware, wiretapping, bugging, video cameras or identification tags.

## 14. EXTRAORDINARY EVENTS.

In no event shall MSP or its subcontractors, whether under these Terms, Requested Services   or subsequent SOW, other work order or otherwise in connection with any of them, be liable in contract, tort, third-party liability, breach of statutory duty or otherwise, in respect of any direct, indirect or consequential losses or expenses, including without limitation loss of anticipated profits, company shut-down, third-party loss or injury, any loss because of data breach, any loss of personally identifiable or protected information, goodwill, use, market reputation, business receipts or contracts or commercial opportunities, whether or not foreseeable, if such loss was the result of a cyberattack or any other event not contemplated by these Terms.

## 15. LIMITATION OF LIABILITY.

THIS SECTION LIMITS THE LIABILITIES ARISING UNDER THESE TERMS, ANY SOW OR ANY REQUESTED SERVICES.  THE PARTIES ACKNOWLEDGE AND AGREE MSP WOULD NOT ENTER INTO THESE TERMS WITHOUT THE LIMITATIONS DESCRIBED IN THIS SECTION. IN NO EVENT OR CIRCUMSTANCE SHALL MSP OR ANY OF MSP’S AFFILIATES FOR THEMSELVES AND EACH OF THEIR RESPECTIVE AGENTS, EMPLOYEES, OFFICERS, DIRECTORS, MEMBERS, SHAREHOLDERS, NOMINEES, CONSULTANTS, SUBCONTRACTORS, REPRESENTATIVES, SUCCESSORS AND ASSIGNS BE LIABLE TO CLIENT OR ANY OF CLIENT’S AFFILIATES AND EACH OF THEIR RESPECTIVE AGENTS, EMPLOYEES, OFFICERS, DIRECTORS, MEMBERS, SHAREHOLDERS, NOMINEES, CONSULTANTS, REPRESENTATIVES, SUCCESSORS AND ASSIGNS OR ANY OTHER THIRD PARTY FOR ANY SPECIAL, INCIDENTAL, SPECULATIVE, CONSEQUENTIAL, PUNITIVE, EXEMPLARY, OR INDIRECT LOSSES OR DAMAGES; LOSS OF GOODWILL; LOST PROFITS; LOSS OF BUSINESS; WORK STOPPAGE; DATA LOSS; LOSS OF INTELLECTUAL PROPERTY; COMPUTER FAILURE OR MALFUNCTION; OR ANY AND ALL OTHER COMMERCIAL DAMAGES OR LOSSES ATTRIBUTABLE OR RELATED TO MSP’S PERFORMANCE OF THE REQUESTED SERVICES OR OBLIGATIONS UNDER THESE TERMS. MSP’S AGGREGATE LIABILITY RELATING TO ANY OF THE REQUESTED SERVICES OR THESE TERMS OR A SOW SHALL BE STATED IN THE APPLICABLE SOW BETWEEN THE PARTIES; IF NO AGGREGATE LIABILITY IS STATED IN THE APPLICABLE SOW, MSP’S AGGREGATE LIABILITY SHALL NOT EXCEED THE TOTAL FEES PAID OR PAYABLE BY CLIENT TO MSP UNDER SUCH SOW DURING THE THREE (3) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO SUCH LIABILITY (OR, FOR A SOW WITH ONLY ONE-TIME OR NON-RECURRING FEES, THE TOTAL FEES PAID OR PAYABLE UNDER SUCH SOW). THE LIMITATIONS IN THIS SECTION 15 APPLY TO ANY CLAIM ARISING FROM OR RELATING TO MSP’S USE OF AI TOOLS UNDER SECTION 28. NOTWITHSTANDING THE FOREGOING, THE LIMITATIONS AND EXCLUSIONS IN THIS SECTION 15 SHALL NOT APPLY TO CLAIMS MADE AND ACCEPTED WITHIN THE AVAILABLE COVERAGE OF MSP’S ERRORS AND OMISSIONS OR CYBER LIABILITY INSURANCE, BUT ONLY TO THE EXTENT OF AMOUNTS ACTUALLY PAID BY SUCH INSURER (EXCLUDING ANY DEDUCTIBLE OR SELF-INSURED RETENTION). MSP IS NOT REQUIRED TO DISPUTE ANY COVERAGE DETERMINATION MADE BY ITS CARRIER.

Each Party shall have two (2) years from the accrual of a cause of action to bring such action. If either Party fails to bring such action within two (2) years of its accrual, then such Party shall be deemed to have waived whatever rights such Party may have had in relation to such cause of action including all legal and equitable remedies.

## 16. MUTUAL INDEMNIFICATION AND HOLD HARMLESS.

Subject to Section 15 above, each Party agrees to indemnify, defend and hold the other Party (and such Party’s affiliates, agents, employees, officers, directors, members, shareholders, nominees, consultants, subcontractors, representatives, successors, and assigns) harmless from and against any and all losses, damages, costs, expenses or liabilities, including reasonable attorneys’ fees, (collectively, “Damages”) that arise from, or are related to, (i) the breach of this Agreement by such Party against whom indemnification is claimed or sought; (ii) any fraud, willful misconduct, or gross negligence solely undertaken or caused by the Party against whom indemnification is claimed or sought; or (iii) Damages arising out of any alleged infringement of copyrights, patent rights and/or the unauthorized or unlicensed use of any material, property or other work solely undertaken or caused by the Party against whom indemnification is claimed or sought in connection with the performance of such party’s duties or obligations under the Terms or any SOW; provided, however, that the indemnification obligations set forth in (i) and (ii) shall not apply in the event of any joint, concurring, comparative, or contributory fraud, willful misconduct, or gross negligence.  The preceding indemnification obligations are conditioned on any indemnified Party: (i) notifying the indemnifying Party promptly in writing of such action; (ii) reasonably cooperating and assisting in such defense; and (iii) giving sole control of the defense and any related settlement negotiations to the indemnifying Party with the understanding that the indemnifying Party may not settle any claim in a manner that admits guilt or otherwise prejudices the indemnified Party, without consent.

## 17. MSP INSURANCE.

MSP agrees to maintain insurance coverage that is reasonably required in connection with these Terms or any SOW, including but not limited to, workers compensation, general liability, and cyber liability errors and omissions insurance. Upon request by Client, MSP shall provide certificates of insurance evidencing such insurance signed by an authorized representative of the insurer.

## 18. CLIENT INSURANCE.

Client agrees to maintain, at its sole cost and expense, insurance coverage that is reasonably required by MSP in connection with these Terms or any SOW, including, without limitation, workers compensation and general liability insurance with a minimum limit of One Million Dollars ({{client_insurance_minimum}}) per occurrence. MSP strongly recommends that Client also maintain cyber and privacy liability insurance appropriate to Client’s HIPAA exposure; Client acknowledges that MSP is not liable for any loss, damage, breach cost, regulatory penalty, or third-party claim that would have been covered by cyber and privacy liability insurance had Client obtained such coverage. Upon request by MSP, Client shall provide certificates of insurance evidencing such insurance signed by an authorized representative of the insurer, including proof of payment of any applicable premiums or amounts due thereunder. In the event Client fails to maintain the required insurance coverage, MSP may, at its sole discretion, suspend the Requested Services until Client provides evidence of the required insurance or may terminate the Terms or any SOW for a material breach.  If Client is supplied with any MSP equipment, Client agrees to acquire and maintain, at its sole cost, insurance for the full replacement value of that equipment.

18.1         Cyber and Privacy Insurance. Client acknowledges that Client is solely responsible for obtaining and maintaining, for the duration of these Terms, its own Cyber and Privacy Liability Insurance to adequately insure its cyber exposures. Client acknowledges that MSP does not provide Client with any form of Cyber and Privacy Liability or other insurance coverage in connection with the Services or an executed SOW and that Client’s use of the Services does not, in any way: (i) replace a Cyber and Privacy Liability policy, (ii) mitigate Client’s need for Cyber and Privacy Liability insurance coverage or (iii) relieve Client’s responsibility for obtaining its own Cyber and Privacy Insurance coverage.

18.2         Commercial Property Insurance. Client shall secure at Client’s own cost and expense property insurance for the full replacement value of Client’s System(s) and equipment that may be applicable to these Terms or any SOW.

18.3         Mutual Waiver of Subrogation.  TO THE EXTENT PERMITTED BY LAW, EACH PARTY WAIVES ALL RIGHTS AGAINST THE OTHER PARTY FOR RECOVERY OF DAMAGES TO THE EXTENT THESE DAMAGES ARE COVERED BY THE WORKER’S COMPENSATION AND EMPLOYER’S LIABILITY, PROFESSIONAL LIABILITY, GENERAL LIABILITY, PROPERTY INSURANCE, COMMERCIAL UMBRELLA/EXCESS, CYBER AND PRIVACY OR OTHER COMMERCIAL LIABILITY INSURANCE OBTAINED BY EITHER PARTY. CLIENT WILL NOT HOLD MSP, ITS SUBCONTRACTORS AND/OR THIRD-PARTY SERVICE PROVIDERS RESPONSIBLE FOR SUCH LOSSES AND WILL CONFIRM THAT CLIENT’S INSURANCE POLICIES REFERENCED ABOVE PROVIDE FOR THE WAIVER OF SUBROGATION INCLUDED IN THESE TERMS.
## 19. DISCLAIMERS.

The express remedies set forth in these Terms will constitute Client’s exclusive remedies, and MSP’s sole obligation and liability, for any claim (a) that a Service or deliverable provided hereunder does not conform to specifications or is otherwise defective, or (b) that the Services were performed improperly.

EXCEPT FOR THE WARRANTIES MADE BY MSP IN SECTION 9, WHICH ARE LIMITED WARRANTIES AND THE ONLY WARRANTIES PROVIDED TO CLIENT, THE SERVICES AND DELIVERABLES ARE PROVIDED STRICTLY “AS-IS.”  MSP DOES NOT MAKE ANY ADDITIONAL WARRANTIES, EXPRESS OR IMPLIED, ARISING FROM COURSE OF DEALING OR USAGE OF TRADE, OR STATUTORY, AS TO THE DELIVERABLES OR SERVICES PROVIDED HEREUNDER, OR ANY MATTER WHATSOEVER.  THE PARTIES DISCLAIM ALL WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, SATISFACTORY QUALITY, TITLE AND NON-INFRINGEMENT.

MSP PROVIDES NO WARRANTY THAT THE REQUESTED SERVICES OR ANY DELIVERABLES WILL MEET ANY OF CLIENT REQUIREMENTS EXCEPT AS SET FORTH HEREIN, THAT ANY DELIVERABLES WILL OPERATE IN THE COMBINATIONS THAT CLIENT MAY SELECT FOR USE, THAT THE OPERATION OF ANY DELIVERABLES WILL BE UNINTERRUPTED, SECURE OR ERROR-FREE, OR THAT ALL ERRORS WILL BE CORRECTED.  IF PRE-PRODUCTION (E.G., “ALPHA” OR “BETA”) RELEASES OF SOFTWARE ARE PROVIDED TO CLIENT, SUCH COPIES ARE PROVIDED “AS-IS” WITHOUT WARRANTY OF ANY KIND.

No statement by any MSP employee or agent, orally or in writing, will serve to create any warranty or obligation not set forth herein or to otherwise modify these Terms in any way whatsoever.

## 20. SEVERABILITY.

If any provision hereof or any SOW is declared invalid, illegal or unenforceable by a court of competent jurisdiction, such provision will be ineffective only to the extent of such invalidity, illegality or unenforceability so that the remainder of that provision and all remaining provisions of these Terms or any SOW will be valid and enforceable to the fullest extent permitted by applicable law. The invalidity of any part of these Terms shall not render invalid the remainder of the Terms.

## 21. AMENDMENT.

No amendment or modification of this Agreement or any SOW will be valid or binding upon the Parties unless such amendment or modification is expressly agreed to in a signed writing by authorized representatives of both Parties. Notwithstanding the foregoing, MSP may make non-material updates to these Terms (including clarifications, typographical corrections, third-party vendor references, and administrative updates) by posting the updated version at {{msp_legal_url}} and providing Client with written notice of the update. Any material change to these Terms — including changes to pricing structure, liability limitations, indemnification obligations, term or termination provisions, dispute resolution, or the scope of Requested Services — requires a signed writing by both Parties to be effective against Client.

## 22. RELATIONSHIP.

Each Party is an independent contractor, and these Terms do not make the Parties principal and agent, partners, employer and employee; nor do these Terms create a joint venture.  It is further understood that there is no relationship, including but not limited to a partnership, joint venture, subcontractor or other commission-based relationship, between any third party that referred MSP or Client to the other Party.

## 23. LAW.

These Terms shall be governed by and construed in accordance with the laws of the State of {{venue}} without reference to principles of conflicts of laws.  The Parties irrevocably submit to the exclusive jurisdiction of the courts of the State of {{venue}}.

23.1         DISPUTE RESOLUTION.  Prior to initiating any litigation, the Parties agree to attempt to resolve any dispute, claim, or controversy arising out of or relating to these Terms or any SOW through non-binding mediation. Either Party may initiate mediation by providing written notice to the other Party. The Parties shall mutually agree on a mediator within fifteen (15) days of such notice; if the Parties cannot agree, each Party shall select one mediator and those two mediators shall select a neutral third mediator. The cost of mediation shall be shared equally by the Parties. If mediation fails to resolve the dispute within sixty (60) days of initiation, or if either Party fails to participate in mediation in good faith, either Party may pursue its rights and remedies in the courts of the State of {{venue}} as set forth in Section 23. Nothing in this Section 23.1 shall prevent either Party from seeking emergency injunctive or equitable relief from a court of competent jurisdiction.

## 24. WAIVER.

Failure by either Party to insist upon strict performance of any provision herein shall not be deemed a waiver by such Party of its rights or remedies, or a waiver by it of any subsequent default by the other Party.

## 25. FORCE MAJEURE.

Neither Party will be liable to the other Party for delays or failures to perform its obligations under these Terms, any SOW, or any Requested Services because of circumstances beyond such Party’s reasonable control.  Such circumstances include, but will not be limited to, any acts or omissions of any governmental authority, natural disaster, act of a public enemy, acts of terrorism, riot, sabotage, pandemic, disputes or differences with workmen, power failure, communications delays/outages, delays in transportation or deliveries of supplies or materials, cyberwarfare, cyberterrorism, or hacking, malware or virus-related incidents that circumvent then-current anti-virus or anti-malware solution, or if such loss, delay or failure to perform was the result of or arose from any act of terrorism, strike or similar labor action, war, invasion, act of foreign enemy, hostilities or warlike operations, civil war, rebellion, revolution, insurrection, malfunction of electrical, mechanical or telecommunications infrastructure and equipment or services, any satellite failure, or from any fire, flood, earthquake, volcanic eruption, explosion, lightning, wind, hail, tidal wave, landslide, act of God, national or global pandemic, or other physical event and civil commotion assuming the proportions of or amounting to an uprising, or any action taken in controlling, preventing or suppressing any of these things, including any such act or series of acts of any person or group(s) or persons, whether acting alone or on behalf of or in connection with any organization(s), committed for political, religious or ideological purposes including but not limited to the intention to influence any government and/or to put the public in fear for such purposes by using activities perpetrated electronically that are directed towards the destruction, disruption or subversion of communication and information systems, infrastructure, computers, telecommunications or electronic networks and/or its content thereof or sabotage and or threat therefrom.

## 26. ASSIGNMENT.

Client shall not assign, transfer, subcontract, or delegate any of its rights, duties, and/or obligations under these Terms or any SOW without the prior written consent of MSP, except in connection with a Change of Control as provided below. Client shall provide MSP with written notice at least thirty (30) days prior to (or, if prohibited by law or confidentiality obligations, promptly following) any merger, acquisition, consolidation, sale of all or substantially all of its assets, or other transaction or series of transactions in which the persons or entities that control Client, directly or indirectly, are changed (a “Change of Control”). Upon a Change of Control, Client’s successor shall assume, and shall be bound by, these Terms and all SOWs then in effect, and Client and such successor shall be jointly and severally liable for all amounts owed to MSP. MSP may, in its sole discretion, permit early termination of any SOW in connection with a Change of Control on such terms as MSP may specify in writing; provided that any such early termination shall not be effective unless and until all fees, invoices, offboarding charges, and other amounts accrued through the termination date have been paid in full, and MSP’s agreement to any early termination shall not waive any amounts owed or any of MSP’s rights or remedies. These Terms and any SOW will be binding upon and inure to the benefit of the Parties hereto and their successors and permitted assigns. MSP may assign, transfer, subcontract, or delegate any of its rights, duties, and/or obligations under these Terms or any SOW to a successor in ownership in connection with any merger, consolidation, or sale of substantially all of the assets of its business, or any other transaction in which ownership of more than fifty percent ({{change_of_control_voting_equity_percent}}%) of its voting equity is transferred; provided, however, that such successor or assignee expressly assumes MSP’s obligations hereunder in writing.

## 27. Survival.

The provisions contained in this MSA or any SOW that by their context are intended to survive termination or expiration will survive.

## 28. Artificial Intelligence.

(A) MSP may from time to time use artificial intelligence, machine learning, or other automated tools (collectively, “AI Tools”) in the course of providing Requested Services, including for drafting communications, generating scripts, summarizing tickets, analyzing logs, and supporting technical decision-making. MSP shall not submit Client’s protected health information to any AI Tool that is not contractually validated for HIPAA compliance under a signed BAA. Client acknowledges and consents to MSP’s general use of AI Tools consistent with this Section 28(A). MSP remains responsible for the accuracy and appropriateness of its work product regardless of whether AI Tools were used in its creation.

(B) Client is solely responsible for evaluating, approving, managing, and using any artificial intelligence tool, automation, integration, application, platform, or other third-party technology selected or authorized by Client for use in connection with the Services, other than AI Tools used by MSP under Section 28(A) (collectively, “Client AI and Third-Party Technology”), including its security, privacy, data handling, compliance, outputs, permissions, vendor terms, access rights, and usage-based costs. MSP’s role with respect to Client AI and Third-Party Technology, if any, is limited to providing requested technical configurations or deployments at Client’s direction, and MSP is not responsible for evaluating, auditing, monitoring, validating, endorsing, controlling, or guaranteeing any Client AI and Third-Party Technology, its outputs (including their accuracy, completeness, or reliability), vendor practices, compliance status, or charges. Client is responsible for all related user policies, training, acceptable-use rules, data-handling practices, and compliance obligations, including determining what Client data, Confidential Information, personally identifiable information, or protected health information is entered into, processed by, or made accessible to any Client AI and Third-Party Technology, and for obtaining any required BAA with the applicable provider as set forth in Section 2.2. Client shall indemnify, defend, and hold harmless MSP from and against any third-party claims and Damages (as defined in Section 16) arising from Client’s authorization or use of Client AI and Third-Party Technology, and any MSP liability relating to Client AI and Third-Party Technology is subject to Section 15 (Limitation of Liability).

## 29. MSP Business Continuity.

MSP maintains commercially reasonable business continuity measures, including redundant systems, cloud-based tooling, and geographically distributed personnel where practical. In the event of a disruption to MSP’s own operations, MSP will use best-efforts under the circumstances to restore service delivery and to communicate status to Client. MSP’s business continuity measures are provided on a best-efforts basis and do not constitute a guaranteed service level. MSP’s liability for delays or failures caused by disruptions to MSP’s own operations remains subject to Section 15 (Limitation of Liability) and Section 25 (Force Majeure).

## 30. ENTIRE AGREEMENT AND ASSENT.
These Terms, together with each SOW (including any appendices thereto) and any BAA executed between the Parties, constitute the entire agreement between the Parties with respect to the subject matter hereof, and supersede all prior and contemporaneous agreements, proposals, quotes, understandings, representations, and communications, whether written or oral, with respect to such subject matter, including any prior versions of these Terms and any master service agreement, terms of service, or similar terms previously entered into between the Parties or previously posted by MSP. Upon Client’s execution of an SOW referencing these Terms, these Terms shall govern all Requested Services then in effect between the Parties, including those provided under any SOW executed prior thereto, except to the extent such SOW expressly provides otherwise. Nothing in this Section 30 shall limit the order of precedence set forth in the preamble, the update process set forth in Section 21, or the terms of any BAA, which shall control with respect to protected health information.

These Terms are incorporated by reference into each SOW by hyperlink to {{msp_legal_url}} (or such other URL as MSP may designate), and Client is not required to sign these Terms separately. By executing an SOW, whether by handwritten, electronic, or digital signature, Client represents that it has had the opportunity to access, review, and download these Terms, and agrees to be bound by the version of these Terms in effect as of the Effective Date of such SOW, as thereafter updated in accordance with Section 21. Client’s execution of an SOW, or its acceptance or use of any Requested Services, shall constitute Client’s acceptance of these Terms with the same force and effect as if Client had signed these Terms directly. MSP will retain a copy of each version of these Terms and will provide Client with the version applicable to any SOW upon request. Electronic signatures and records shall be valid and enforceable to the same extent as originals under applicable law. The person executing an SOW on behalf of Client represents that he or she is authorized to bind Client to such SOW and these Terms.

`;
