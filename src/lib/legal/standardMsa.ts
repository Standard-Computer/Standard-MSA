// Sean's StandardMSA v2, the bundled default MSA starter (SHA-5802 / GH #35).
//
// WHERE THIS TEXT CAME FROM, and why that matters: it is the placeholder-form
// body of the Managed Services Agreement published as version `c2d44d43`,
// posted by the author to Standard-MSA GH #35 (comment 7383196815,
// 2026-12-03) for this purpose, with the five pre-publish merge-field fixes
// already in it. GH #35 is explicit that the FILLED live page is a language
// check only and must never be scraped into this file, so no value from it
// is here: every brand-specific name, address, phone, support address,
// support-hours string, governing-law venue and /legal URL is a {{token}}
// filled from THIS install's own settings (src/lib/legal/variables.ts).
//
// IT IS AN EXAMPLE, NOT LEGAL ADVICE — ../legal/templates.ts's
// TEMPLATE_DISCLAIMER is surfaced everywhere this appears, and an operator
// imports it as a DRAFT they edit and publish themselves.
//
// ── WHAT WAS CHANGED, AND NOTHING ELSE ─────────────────────────────────────
//
// The prose is transcribed, not edited. The complete list of changes:
//
// 1. TOKEN SYNTAX. GH #35's mapping table, single-brace to this renderer's
//    double-brace: {brand_name}→{{msp_legal_name}},
//    {brand_address}→{{msp_address}}, {brand_phone}→{{msp_phone}},
//    {brand_support_email}→{{msp_support_email}},
//    {brand_support_hours}→{{msp_support_hours}},
//    {brand_legal_url}→{{msp_legal_url}}, {venue}→{{venue}},
//    {client_signer_*}→{{signer_*}}, and the client/quote tokens unchanged.
//    This version uses neither {effective_date} nor {acceptance_date}.
//
// 2. HEADING DEPTH, one level deeper throughout. The page prints the
//    document title as its h1 and the PDF prints it in the header, so the
//    body's own top level is h2 like every other starter. The four section
//    banners land on h2 and the clauses on h3; remark and ./pdfBlocks.ts
//    both fold h4 onto h3, so the two signature labels render exactly as
//    they did.
//
// 3. FIVE TOKEN-LAYOUT FIXES, no words changed. The source names the client
//    as "{client_legal_name} {client_dba}, of {client_address},
//    {client_city}, {client_state} {client_zip}" in the parties clause and
//    again in the signature block. On the PUBLIC surface every client token
//    renders generic prose, so that itemisation publishes as four phrases in
//    a row — which is ShadowPSA's STA-9105 defect verbatim ("of Customer
//    address on file, Customer address on file, Customer address on file
//    Customer address on file"), and the rule it left behind is: name the
//    full address ONCE. So both places now read "{{client_legal_name}}, of
//    {{client_address}}". {{client_dba}}, {{client_city}}, {{client_state}}
//    and {{client_zip}} remain supported tokens an operator may use in their
//    own draft (GENERIC_PUBLIC, SHA-5805) — they are not used by this body,
//    and no send captures a value for them today.
//    The acceptance line had the same shape — "Accepted by
//    {client_signer_name}, {client_signer_title} ({client_signer_email})"
//    publishes as three generic phrases in a row — so it is re-laid out as
//    the labelled form the Provider block directly above it already uses,
//    keeping all four tokens and the sentence's meaning.
//    Likewise "including quote {quote_number}" → "including
//    {{quote_number}}", because the token's public wording already says
//    "the applicable quote or order form"; and "100%" → "100 percent" in
//    the risk-acknowledgement sentence, which is rhetoric, not a term, and
//    is the one place a figure is neither branded nor negotiable.
//
// 4. NUMERIC COMMERCIAL TERMS BECOME EDITABLE DEFAULTS. One MSP's liquidated
//    damages, escalator, early-termination percentage, emergency rate,
//    interest and finance charges are not the next installer's, and
//    tests/legal/authoring.test.ts holds every starter to the company bar of
//    no hard-coded amount, rate or multiplier in template prose. Each is a
//    {{token}} below with the source's own figure as the DRAFT DEFAULT, so
//    an operator who changes nothing publishes the same terms. Where the
//    source wrote a figure twice ("five percent (5%)") the spelled-out
//    duplicate collapses into the token: leaving it would let an edited
//    default contradict the words beside it. The two facility thresholds go
//    the same way; the equipment's electrical and clearance specs do not,
//    because they state what the hardware needs rather than a term either
//    party negotiates.
//
// 5. WHITESPACE AND MARKDOWN ESCAPES, no words and no legal effect. One
//    U+00A0 NO-BREAK SPACE in the source is an ordinary space here, in
//    section D clause 10 item 5 ("…PROVIDER's insurance policy or UP TO THE
//    FEES ACTUALLY PAID…"); and the source's two `\$` escapes left with the
//    two dollar figures they escaped, which are now {{tokens}}. Listed
//    because the value of this list is that it is EXHAUSTIVE: the next
//    person to audit the transcription reconciles to it, and should not have
//    to wonder whether they found a class nobody wrote down. (Raised as N1 by
//    the independent review of PR #38, which reconstructed the source and
//    diffed it rather than trusting this comment.)
//
// The transcription is pinned by tests/legal/standardMsa.test.ts, which
// holds the token inventory, the heading shape, the defaults and the
// no-leak/no-raw-token/round-trip-to-PDF properties.
//
// A NOTE ON THE TWO LATE-CHARGE TOKENS. late_finance_charge_monthly_percent
// and late_finance_charge_apr_percent state ONE term twice — the source's
// words are "1.5% per month (18% APR)" — and nothing derives one from the
// other, because the template system has no computed values and the
// transcription may not reword the clause. An operator who edits one must
// edit the other; docs/SELF-HOSTING.md says so beside the figures.

/**
 * Draft defaults for the numeric terms in the body above.
 *
 * `as const satisfies` rather than an annotation: these twelve values are an
 * installer's commercial terms, and this module export is the only handle on
 * them (`starterTemplate("msa").variables` is reference-identical to it), so
 * they are frozen at the type level.
 */
export const STANDARD_MSA_DEFAULTS = {
  nonsolicit_liquidated_damages: "$150,000.00",
  vendor_cost_increase_multiplier: "1.3",
  minimum_annual_increase_percent: "5",
  maximum_annual_increase_percent: "20",
  early_termination_percent: "90",
  facility_temperature_range_f: "60-80",
  facility_maximum_humidity_percent: "75",
  emergency_hourly_rate: "$180",
  late_interest_percent: "10",
  late_finance_charge_monthly_percent: "1.5",
  late_finance_charge_apr_percent: "18",
  service_quality_reduction_percent: "20",
} as const satisfies Record<string, string>;

export const STANDARD_MSA_BODY = `## Managed Services Agreement

### Parties and Relationship

This Managed Services Agreement (the "Agreement") is entered into between **{{msp_legal_name}}** ({{msp_address}}) and/or its affiliates (together, the “Provider”) and **{{client_legal_name}}**, of {{client_address}} (the “Client”).

This Agreement is a standing agreement. It is entered into and takes effect simultaneously with Client’s first engagement of Provider, whether by accepting a quote, order, or Statement of Work, or by requesting or receiving any services from Provider. It governs that first engagement and every later engagement between the parties, including all quotes, orders, and Statements of Work, unless a later written agreement signed by both parties expressly states otherwise. Where this Agreement is attached to a quote, including {{quote_number}}, it applies to that quote and to all other engagements.

### Engagement

The Client agrees to allow PROVIDER to administer such services as server / workstation maintenance, monitoring services, network maintenance, security, and data backup & restore procedures as well as any other technical services PROVIDER and the Client agree upon as time progresses.

## Section A. Shared Responsibilities

### 1. Term of Agreement

1.  Provider shall provide the Managed Services outlined on this contract from the "Beginning of Service Date" and continue for the term as first above outlined for consecutive months following the Managed Services "Start Date".

2.  All Existing Contract terms that are shorter in length shall extend to match the length of the longest contract.

3.  All terms of this contract shall amend the terms of prior contracts as if these terms were originally a part of the prior contract and any terms of this contract shall control any conflicts between the terms of this contract and any prior contracts.

4.  This contract shall commence simultaneously with Client’s first engagement of Provider and shall continue until Client or PROVIDER elect to terminate this agreement subject to TERMINATION.

5.  Payment of this agreement shall begin, and shall continue until this agreement is terminated, as stated on the invoices issued by Provider.

6.  Agreement shall NOT be pro-rated nor reimbursed if agreement is terminated before the entirety of the 30 day billing cycle is expired.

### 2. Client / Provider Relationship

1.  It is agreed that PROVIDER is providing services as an independent contractor and not as an employee in providing any and all services as outlined in this contract.

2.  PROVIDER and the Client agree that this contract does NOT create a joint-venture or partnership between the two parties.

3.  PROVIDER agrees to provide services in a “timely” and “reasonable” manner which can and may vary as deemed appropriate by “normal” technology services provider industry

### 3. Ownership

10. Client retains ownership of all equipment deployed at Client’s site which Client has purchased and for which no remaining balance is due on said equipment at time of contract termination.

1.  PROVIDER retains ownership of any and all software installed on Client’s hardware systems for the purposes of providing any services to the Client. Upon contract termination, Client shall allow PROVIDER unrestricted access to reclaim any and all software or hardware (in complete and undamaged condition) leased to Client as part this service agreement.

### 4. Non-Compete

1.  During the Term of this Agreement and for a period of (2) years thereafter, the Client and PROVIDER mutually agree to refrain from solicitation of the employees or previous employee's companies of one another.

### 5. Confidentiality

1.  Each party agrees that during the course of this Agreement, information that is confidential or proprietary may be disclosed to the other party, including, but not limited to, software, technical processes and formulas, source codes, product designs, sales, cost and other unpublished financial information, product and business plans (“Confidential Information”).

2.  Except as provided for in this Agreement, each party shall not make any disclosure of the Confidential Information to anyone other than its employees who have a need to know in connection with this Agreement.

3.  Each party shall notify its employees of their confidentiality obligations with respect to the Confidential Information and shall require its employees to comply with these obligations.

4.  Confidential Information shall not include information that the receiving party can demonstrate (a) is, as of the time of its disclosure, or thereafter becomes part of the public domain through a source other than the receiving party, (b) was known to the receiving party as of the time of its disclosure, (c) is independently developed by the receiving party, or (d) is subsequently learned from a third party not under a confidentiality obligation to the providing party.

### 6. Non-Exclusivity

1.  This Agreement shall not preclude Provider from providing services to others which may result in computer programs, techniques, products and documentation which are competitive, whether or not such materials are similar to materials developed by Provider pursuant to this Agreement.

### 7. Intellectual Property

1.  Provider does not convey nor does Client obtain any right in the programs, systems, data or materials utilized or provided by Provider in the performance of this Agreement; provided, however, that Client shall have a perpetual, royalty-free license to use for Client’s internal business purposes any and all programming deliverables described on the applicable SOW and/or Schedule A from and after full payment to Provider of all amounts due thereunder.

2.  Provider shall hold all right, title, and interest in and to all techniques, methods, policies, procedures, ideas, products, and programs developed by it in connection with the performance of the Agreement.

### 8. Non-Solicitation

10. The Client understands that Provider has substantial expense in terms of time and money spent for the advertising, screening, testing, training, and experience development of its personnel, in addition to, the consequential impact an employee may have on the revenue activity to Provider.

11. Client agrees not to solicit, hire or otherwise contract with any employee and/or independent contractor of Provider without the expressed written consent of Provider while said employee and/or independent contractor is in the employment or contract of Provider or within two (2) years after leaving employment of Provider.

12. Client further agrees to indemnify and compensate Provider for liquidated damages that may be suffered by Provider relevant to the impact of their solicitation of the employee. The liquidated damages for breach of this clause shall not be less than {{nonsolicit_liquidated_damages}}.

### 9. Immigration law compliance

1.  The contracting parties affirm, for the duration of the agreement, that they will not violate federal immigration law or knowingly employ, hire for employment, or continue to employ an unauthorized alien.

2.  Furthermore, a contracting party found to be in violation of this provision shall be deemed in breach of the agreement and shall be responsible for all damages resulting therefrom.

### 10. Personal guaranty

1.  Each and every obligation of this Agreement is hereby personally guaranteed by the undersigned.

2.  The guaranty hereby given is unconditional during its duration and is coupled with an interest in order to induce Provider to enter into this Agreement with the Client.

3.  During the term of this Agreement, every mention of the "Client" hereinabove shall be applicable as a personal and individual obligation to the undersigned as Guarantor in the event the Client shall fail to fulfill any such obligation to the Provider.

### 11. Managed services rate increases and adjustments

1.  The Managed Services rate(s) is based on rate(s) and tariff(s) as provided by Provider and Provider's underlining vendor(s). Should any vendor rate(s), element(s), or other costs for Provider increase during the contract period, Provider may increase the rate Provider charges to the Client in an amount equal to {{vendor_cost_increase_multiplier}}x the underlying cost increase (“Provider Rate Increase”).

2.  All recurring service rates automatically increase by a minimum of {{minimum_annual_increase_percent}}% each year (“Minimum Increase”). The Minimum Increase is applied without notice to Client and takes effect on the first invoice issued on or after each annual anniversary of this Agreement. The total annual increase shall not exceed the greater of the Provider Rate Increase, the Minimum Increase, the Consumer Price Index rate of inflation (specifically the CPI-U), and {{maximum_annual_increase_percent}}%.

3.  Where the total increase in any year will exceed {{minimum_annual_increase_percent}}%, Provider will give Client written notice of the increase, to the email or mailing address on file with Provider, at least thirty (30) days before it takes effect. No notice is required for the Minimum Increase.

4.  Notwithstanding the foregoing, in the event of any change in applicable law, regulation, decision, rule or order that materially affects Provider's ability or cost to provide the Service, Provider may modify this Agreement (and any services or rate of services provided hereunder) upon prior written notice to Client.

5.  Client agrees to pay all rate increases. Continued receipt of services, or payment of any invoice reflecting an increased rate, constitutes acceptance of that rate.

### 12. Renewal and post-termination transition obligations

1.  The initial term of this Agreement is the term stated on the quote, order, or Statement of Work accepted by Client. If no term is stated, the initial term is one (1) year. At the end of the term, the services and payment renew automatically for successive terms equal in length to the initial term, and continue to renew in that manner until canceled by either party with ninety (90) days’ written notice to the other party before the end of the then-current term.

2.  **Term Reset on Added Services.** Each time Client adds any service, product, subscription, license, or recurring item to this Agreement, whether by accepting a quote, order, or Statement of Work or by requesting or receiving the addition, the term of this entire Agreement, including all previously contracted services, restarts on the date the addition takes effect and runs for a term equal to the then-current term of this Agreement, or the term stated on the new quote, order, or Statement of Work, whichever is longer. The end date of this Agreement is always the latest of (i) the end date of the then-current term, (ii) the end date of the term on any accepted quote, order, or Statement of Work, and (iii) the end date resulting from the most recent addition; an addition never shortens the term. The anniversary date of this Agreement is the start date of the most recent addition, and all services renew together on that date. Routine changes in the quantity of Managed Devices under an existing service do not restart the term.

3.  **Discounted Multi-Year Terms.** Where Provider offers a discounted rate in exchange for a term longer than one (1) year, the term stated on the quote controls, and the Agreement renews for successive terms of that same length unless the quote states a different renewal term. Client acknowledges that the discount is conditioned on completing the full term, and that Early Termination Charges apply to the entire remainder of a discounted term.

4.  Upon termination the Clients may (1) Relinquish the equipment owned by Provider or (2) Enter into a new contract with Provider for continued services. In order for the Client to have uninterrupted services, Provider may have to enter into underlying contracts for software, licensing, services, subscriptions, pre‑purchased products, or other underlying products and services (collectively referred to as "Contracts"); upon termination the Client agrees to be responsible for any Contracts which extend beyond the termination date by either (1) moving them into the Client's name or (2) by paying the termination associated with those Contracts.

5.  Regardless the Client will be responsible to pay Provider for 1 month of service beyond the termination date to provide continuity of services for the Client and allow ample time for Provider to terminate any underlying services and remove all equipment and software.

### 13. Early termination charges and termination notice requirements

1.  If a service of this agreement is terminated (in whole or in part) prior to the term of the contract the Client will be subject to early termination charges equal to {{early_termination_percent}}% of the monthly recurring charges times the number of months remaining.

2.  Client agrees to pay all such Early Termination Charges within 30 days of Client's notice of termination or immediately upon receipt of specified invoice by Provider and Client agrees that transitional services or information shall be provided by Provider until the Early Termination Charges have been paid.

3.  All requests to terminate services must be submitted in writing to Provider 90 days prior to the termination effective date.

## SECTION B. Provider Responsibilities.

Contingent upon Service Level Agreement option selected (See Service Level Agreement Options Addendum), these services are combined into a month-to-month service fee. Portions of these services CAN be amended to be added to or removed at any time but shall NOT be prorated if the monthly service cycle set forth in this contract has not yet expired at time of cancellation.

### 1. Performance

1.  This agreement authorizes all actively employed PROVIDER team members to perform support services without prior consent for any support instance whether it be routine maintenance or emergency issue response.

2.  PROVIDER does NOT guarantee support services will be error free or without incident which may cause interruptions to practice functionality in the course of requested services performed.

3.  PROVIDER agrees to perform maintenance services on the Client’s computer systems (which includes servers, workstations, and associated network components and peripherals) at the quoted hourly rate.

4.  Provider is not responsible for any issues or lack of functionality due to the failure of the internet, voice carrier, local network, firewalls and switches, software, or any other services provided by a third party (or the Client) that are necessary for the function of the system or features of the system (i.e. AT&T, Spectrum, Windstream, CenturyLink, in-house IT Person, IT Company, Software provider, etc.). Any time spent working to resolve a problem such as these will be billable to the Client.

5.  The Client agrees to allow PROVIDER to administer such services as server / workstation maintenance, monitoring services, network maintenance, security, and data backup & restore procedures as well as any other technical services PROVIDER and the Client agree upon as time progresses.

6.  It is agreed that PROVIDER is providing services as an independent contractor and not as an employee in providing any and all services as outlined in this contract.

7.  PROVIDER agrees to perform services in a “timely” and “reasonable” manner which can and may vary as deemed appropriate by “normal” technology services provider industry standards. Response times will vary based-upon availability at a given time and severity of the issue.

8.  PROVIDER agrees to perform service and maintenance for the Client’s computer systems at the location which is designated in the final section of this Agreement when requested to do so by Client.

9.  PROVIDER agrees to perform maintenance services on the Client’s computer systems (which includes servers, workstations, and associated network components and peripherals) at the quoted hourly rate.

10. The level of service and maintenance performed for the Client shall be designated in this Agreement in the section entitled “Service Agreement Type”.

11. Compensation required by PROVIDER in this Agreement for services and maintenance of computer systems is solely associated with labor charges.

### 2. Equipment Monitoring Limitation of Liability

12. Selected software application /tools applied by PROVIDER to each compatible device on your network which provides real-time health analysis and report data. This allows our technicians to more promptly and effectively respond to and diagnose any possible equipment health alert notification.

13. PROVIDER is released of any fault if the selected monitoring application malfunctions or is otherwise unable to properly diagnose a hardware failure. The monitoring tool is to be used solely as an assistance in establishing an overall health electronic hardware health

### 3. Antivirus Software monitoring & Protection

14. Antivirus application embedded / included with the RMM equipment health monitoring application to provide real-time virus and security protection. This embedded antivirus application allows PROVIDER to provide updates remotely as well as to provide the ability to generate reports and notifications for potential threats.

15. PROVIDER is not liable or responsible for intrusions, viruses, data, data loss or corruption, hardware or software malfunction.

16. Notwithstanding anything herein to the contrary, Provider shall not be liable for failure of performance due to causes including fire, vandalism, ransomware or cyber crime, cable cut, storms, government action, national emergencies, labor difficulties, supplier failures or shortages. Provider’s total liability shall not exceed the amount actually paid by Client to Provider for the services during the six (6) months preceding the claim. In no event shall Provider be liable for indirect, incidental, special, consequential, or punitive damages.

17. PROVIDER has the Client’s consent to charge the Client to repair or correct any software or hardware failures or malfunctions not fully prevented by the antivirus application, provided that PROVIDER discloses estimated costs of repair prior to beginning any repairs PROVIDER deems necessary.

18. These repair costs shall be reported to Client’s designated responsible staff member.

19. Client agrees that PROVIDER uses best practices and, to the best of their ability, will research, recommend, and implement best practices antivirus software solutions as often as PROVIDER deems appropriate and in a calendar time-frame which PROVIDER deems appropriate.

20. Limit of Liability: PROVIDER is released of any fault if the selected antivirus software application “malfunctions”. PROVIDER does NOT guarantee that the provided antivirus application can or will fully protect against all hardware infections or intrusions. PROVIDER is released of any fault if or when antivirus software found to be superior to currently utilized antivirus software is released.

### 4. Critical Data backup

21. PROVIDER does NOT guarantee that the provided backup software system will NOT malfunction, that any backup will be complete or restorable, or that data can be recovered to any particular point in time or within any particular time period. PROVIDER shall NOT reclaim, reimburse, or compensate the Client for ANY data loss, including data loss caused by a malfunction of the backup software system. PROVIDER’s sole obligation with respect to backups is to use commercially reasonable efforts to configure, monitor, and periodically test the backup system in accordance with the Support Agreement that Client has agreed to. The Client agrees that PROVIDER is released of ALL liability in the event of data loss, and that the use of commercially reasonable efforts fully satisfies PROVIDER’s obligations, regardless of whether any particular backup or test was performed or succeeded. This release does not depend on Client being in good standing; however, PROVIDER has no obligation to perform backup services, tests, or restores while Client is in breach of this Agreement or is not current on all money owed to PROVIDER.

22. Automated backup software provided and integrated by PROVIDER shall perform complete time-point images of data server to be referred to in the case of server malfunction or any data loss. The Client agrees to purchase any necessary recommended equipment to facilitate proper functionality of this system.

### 5. Software Updates

23. Microsoft Windows Security Updates are required by both PROVIDER and HIPAA regulations. They must be performed regularly to minimize potential internet or software vulnerability threats.

24. PROVIDER shall have complete discretion on when Microsoft Windows updates are performed and to which systems they are applied. This Agreement gives PROVIDER consent to perform Windows Updates without further acknowledgement or authorization unless otherwise stated in this Agreement and that related charges for performing these services may apply.

25. Servers or Workstations which have been powered-down or otherwise disconnected from network access may need to be manually updated when they are made online. This may incur additional labor charges at the discretion of PROVIDER. It is NOT the responsibility of PROVIDER to ensure that all computer equipment remains “online” and available for necessary security patches and updates at the time which PROVIDER implements them.

26. The Client agrees that any Client-requested or instituted software updates which PROVIDER deems inappropriate or prior to PROVIDER recommendation or which cause harmful or undesirable effects are NOT the responsibility of PROVIDER.

### 6. Systems Health Monitoring and/or Management

1.  The Client agrees to allow PROVIDER to install and manage a remote monitoring agent software of their election for the sole purpose of monitoring and managing their information technology systems.

2.  The remote monitoring and management system provides the following services: Systems health monitoring for server, workstation, firewall, and automated backup. Scheduled Microsoft Windows Updates. Scheduled antivirus scans.

3.  PROVIDER has the right to add or remove services provided by the remote monitoring and management system at their discretion at any time. These changes may result in adjustment to the cost of regular Agreement dues.

4.  PROVIDER has the right to make changes to the Client’s systems via the remote access system at any time they deem necessary as part of this Agreement without prior consent.

5.  PROVIDER shall give notice of any changes which affects the Agreement dues prior to performing such actions. This in NO way obligates PROVIDER to receive prior consent for regular systems management, repair, or maintenance which may result in regular or emergency hourly labor charges.

### 7. Network Equipment Support

1.  Network Equipment Support is defined as any labor related to the maintenance of Client network configuration.

2.  Logging refers to any automated “passive” logging which can be enabled on a network hardware appliance including, but not limited to, server, firewalls, etc.

3.  Logging does NOT obligate PROVIDER to “actively” monitor or log Client network hardware appliance that cannot be configured to “passively” log.

4.  Monitoring & Maintenance of networking equipment including firewalls, routers, network switches and any equipment included in the functional trafficking of network data.

5.  Equipment provided by Internet Service Provider (Modem / Router / Radio) shall NOT be monitored—but will be maintained and configured by PROVIDER at their discretion. PROVIDER does NOT guarantee an active internet service connection. This is the sole responsibility of the Internet Service Provider.

### 8. Server Support

1.  Server Support labor shall consist of the following, unless expressly written in this Agreement: All labor related to the maintenance of server hardware and its operating system.

### 9. Workstation Support

1.  Workstation Support labor shall consist of the following, unless expressly written in this Agreement: All practice-critical software (i.e. practice management, imaging, credit charge systems, antivirus, and Microsoft Office productivity software).

2.  Monitoring shall be limited to supported Professional versions of software (Home versions of software Operating Systems will NOT be supported).

3.  All workstation hardware within the practice physical location that is inventoried with Provider.

4.  Any workstations NOT located on the physical premises are NOT the responsibility of PROVIDER to maintain. PROVIDER reserves the right to refuse support services to ANY workstation or equipment located in any physical location other than physical practice location listed with PROVIDER.

5.  PROVIDER reserves the right to accept or deny support services to any computer hardware or equipment that is NOT located on Client’s physical site premises.

### 10. Practice Critical Software

1.  Client agrees to retain active (and in good standing) service agreements with Practice-Critical software vendors to the best of their ability. PROVIDER has the right to terminate this Agreement if failure to retain Practice-Critical software service agreements causes disruption in the ability of PROVIDER to properly and fully support Client in maintaining a “healthy” software functionality status.

2.  PROVIDER is NOT a substitute for software or hardware vendor support agreements. It is NOT the responsibility of PROVIDER to maintain or renew any vendor support agreements on behalf of Client.

3.  The Client agrees to any charges incurred by the software or hardware vendor deemed necessary by PROVIDER in the process of resolving issues related to the critical nature of “normal” business practices.

4.  PROVIDER is in NO way responsible or liable for incurred or outstanding charges by the software or hardware vendor.

### 11. Support Records

1.  Client has the right to request a copy of support history for up to (90) days for the following reports: Backup logs (backup services officially implemented by PROVIDER only), Windows Updates, Antivirus Logs, Firewall Logs.

2.  Client understands that Firewall logs are only available where UniFi, or other designated and approved firewall, is used. Client understands that Firewall logs may be limited to (30) day history.

### 12. Cost Savings

1.  Provider will strive to obtain competitive bids to lower overhead for the practice.

2.  Any cost saving estimates which have been given are not guaranteed.

3.  Prices are for informational use only and are subject to change until approved by all parties.

### 13. Standard of Care | Systems Administration and Change Authority

1.  PROVIDER shall have the right to charge any additional fees deemed appropriate to reverse or resolve any adverse effects which inhibit server, workstation, or equipment functionality

2.  Parts or upgrades that are deemed “necessary” and that are recommended as part of “repair” or regular maintenance “upkeep” shall be billed separate and above any fees collected as a result of this contract Agreement.

3.  Client agrees that PROVIDER uses best practices and, to the best of their ability, will research, recommend, and implement best practices software solutions as often as PROVIDER deems appropriate and in a calendar time-frame which PROVIDER deems appropriate.

### 14. Support Delivery & Remote Services

1.  PROVIDER may perform support services for the Client from a remote location at their discretion if remote support is deemed adequate for any given support request.

2.  This agreement authorizes all actively employed PROVIDER team members to perform support services without prior consent for any support instance whether it be routine maintenance or emergency issue response.

3.  Any video recorded support sessions may be released to the Client at the request of the Client.

4.  PROVIDER is NOT required to provide video recorded support sessions to the Client unless requested by the Client.

5.  Parts or upgrades that are deemed “necessary” and that are recommended as part of “repair” or regular maintenance “upkeep” shall be billed separate and above any fees collected as a result of this contract Agreement.

## Section C. Client responsibilities.

### 1. Internet

1.  Client agrees to maintain a full-time, dedicated internet connection at all times.

2.  Internet speed shall be 50 megabit or higher (where available).

3.  Provider has the right to bill for the additional time for remote or on-site work which is inhibited by or which causes excessive labor hours due to insufficient internet speeds.

4.  Client shall maintain at least (1) static IP address provided by service provider for network configurations where PROVIDER deems it necessary for proper functionality.

5.  Failure to maintain at least (1) static IP which causes disruption in Client network performance or PROVIDER’ ability to properly support the Client may result in termination of this Agreement without prior notice. This includes allowing internet service provider static IP monthly service dues to lapse, whether intentional or by negligence.

### 2. Facility Access

1.  Client agrees to provide physical access to any facility location which is in any way involved with technology services including: shared building utility closets, attic or crawlspace or general office space.

2.  Client shall provide PROVIDER with Any necessary keys and/or passcodes.

3.  Client agrees to allow uninterrupted remote access via internet connection to any technology equipment serviced by PROVIDER at all times unless expressly made exempt by PROVIDER and which is amended and acknowledged in this Agreement.

4.  Client agrees to keep all equipment, including servers, workstations, and network equipment, powered on at all times unless arrangements are made to power down such device. Failure of Client to confirm such “power-down” arrangements have been made and which results in a disruption in the ability of PROVIDER to properly perform support services may result in termination of this Agreement without prior notice.

5.  Client agrees to log-off of all servers and workstations when not being utilized and shall not tamper with “auto log-off” settings set by PROVIDER.

### 3. Environmental Conditions

1.  To ensure satisfactory operation of Provider equipment, Client is responsible to make sure its facility meets the following requirements:

    1.  conduit for cabling is already present if required by building codes;

    2.  room temperature maintained between {{facility_temperature_range_f}} degrees Fahrenheit;

    3.  relative humidity not exceeding {{facility_maximum_humidity_percent}}% non-condensing;

    4.  normal business lighting;

    5.  minimum 20-Ampere, 120-volt AC isolated circuit terminating within six feet of the equipment;

    6.  three-foot minimum clearance in front of equipment;

    7.  Internet demarcation point in the same room as network equipment or extended at Client’s cost.

    8.  Any damage caused by failure of these conditions shall be Client’s responsibility.

### 4. Regulatory compliance

1.  Client recognizes that HIPAA, PCI, and other regulatory compliance are exclusively the Client's responsibility. Client will advise Provider of any compliances necessary for the operation of their business and Provider will work with the Client to assist the Client in meeting those requirements through the proper installation and maintenance of the technology solutions and Client will validate that the deployment and use of the technology meets the required compliances.

2.  Client acknowledges the role of the Covered Entity under HIPAA (Health Insurance Portability and Accountability Act).

3.  PROVIDER acknowledges that PROVIDER may be defined as a Business Associate of Client, and as such, will take commercially reasonable efforts to comply with applicable HIPAA laws and regulations apply.

4.  This Agreement in NO way guarantees the Client to be fully HIPAA Compliant in its current state or by any designated date other than under a regular progress schedule deemed appropriate by PROVIDER.

5.  It is understood and agreed that if Client is a "covered entity" as defined by the Health Insurance Portability and Accountability Act of 1996 (HIPAA) and the federal "Standards for Privacy of Individually Identifiable Health Information" promulgated thereunder at 45 CFR Parts 160 and 164, and PROVIDER is defined as a Business Associate of Client, the use or disclosure of any person's protected health information is governed by the Business Associate Agreement. Further, Client agrees that Client has been informed with information regarding certain requirements of HIPAA for covered entities, including but not limited to, the need for a compliance officer, performance of a risk analysis, implementation of policy and procedures, login monitoring and password protocols, protection from malicious software, data backup plan, disaster recovery plan, proper data disposal procedures, and security updates to software and hardware. Client releases and indemnifies PROVIDER for any claims against PROVIDER as a result of not implementing and executing any and all HIPAA compliance matters.

6.  Client agrees that it is their responsibility to request security planning or consultation meetings with PROVIDER.

7.  Investigations, as part of a data breach investigation or random audit are NOT covered under this Agreement. All requests for reports, documentation, or other network-obtainable audit material shall be billed at the regular billable service rate. Emergency requests for such investigative report or audit material shall be billed at the regular emergency rate of {{emergency_hourly_rate}} per hour.

8.  PROVIDER reserves the right to accept or refuse additional consultation regarding HIPAA risk assessments or questionnaires provided by third party vendors on behalf of the Client

9.  Client is solely responsible for all PCI (Payment Card Industry) attestation or qualification.

10. Provider reserves the right to accept or refuse additional consultation regarding PCI compliance.

### 5. TAX

1.  All consideration under this Agreement is exclusive of any sales, transfer, value added, goods or services tax, fees, surcharges, or other gross receipts based tax imposed against or on products and services (“Taxes”) by Provider hereunder and such Taxes will be added to the consideration where applicable.

2.  The Client shall be responsible for any such Taxes and shall either (i) remit such Taxes to the Provider or (ii) provide Provider with a certificate or other acceptable proof evidencing an exemption from liability for such Taxes.

3.  In the event the Provider fails timely to invoice Taxes on taxable goods or services covered by this Agreement, the Provider shall notify Client, in a timely manner from the time of discovery and Client shall remit such Taxes to Provider.

### 6. Cyber insurance requirement and cyber event remediation payment obligations

1.  Client is required to purchase cyber insurance, and it must extend for the duration of the Agreement to reimburse client for Provider services to mitigate any related cyber event.

2.  The insurance coverage must be based on the perceived exposure and risk associated with Client’s business. Provider fees include but are not limited to any and all time for technical and Client support at emergency rates, consulting, technical tools, forensic tools, systems, processes and controls to attempt to prevent, remediate and/or eliminate a perceived or active cyber threat. Services required may include but are not limited to support for investigations, technical and legal support, gathering forensic evidence andClient support before during and after the event.

3.  Due to the urgency and nature of cyber events, Provider will require a deposit to begin remediation to be applied toward payment of the remediation. Client is wholly responsible for reimbursing Provider in full for any and all of our services, tools and products for remediation. The Client accepts full responsibility for any and all payment for time, software, hardware, resources and any other items needed for the mitigation, consulting and support of a cyber event with or without a cyber insurance policy in effect. The Client will pay Provider within 30 days of an invoice with or without an insurance settlement paid by insurance company to Client. Provider’s payment in full is due by the Client and payment will not be withheld by Client under any circumstance.

### 7. Ticket Submission Workflow

1.  The Client understands that it is the responsibility of the Client to ensure that PROVIDER has received and fully understands the support request in the following approved methods:

    1.  Technical Support {{msp_phone}}

    2.  Email {{msp_support_email}}

2.  PROVIDER is not responsible for service requests which it fails to receive properly and does NOT guarantee that all support requests will be received. Including but not limited to texting, whatsapp, teams, voicemail or email to personal mailboxes.

3.  PROVIDER in no way guarantees that response time is time to “resolution” of support issue.

4.  The Client agrees that any Client-requested or instituted software updates which PROVIDER deems inappropriate or prior to PROVIDER recommendation or which cause harmful or undesirable effects are NOT the responsibility of PROVIDER.

### 8. Regular Support Hours

Regular support hours: {{msp_support_hours}}

Response time for phone, remote, or on-site support shall be next PROVIDER regular support day unless earlier support can be scheduled.

### 9. Emergency Support

Emergency “outside of regular support hours” support will be assessed at the time of the Emergency.

Although PROVIDER will make every effort to offer necessary support outside of regular support hours, PROVIDER reserves the right to respond to any requests for service made outside of regular support schedule in a time-frame which PROVIDER deems appropriate after the start of the next PROVIDER regular service day.

### 10. Compensation

1.  Payment terms, including amounts, due dates, and billing frequency, are defined on each invoice issued by Provider. If a payment term on an invoice conflicts with this Agreement, the invoice controls.

2.  Payments made by the Client will be applied to the oldest invoice first.

3.  PROVIDER is NOT responsible for invoices deemed “not received” at the email address designated by the Client.

4.  Client acknowledges that monthly contract plan dues are collected in a prepaid manner for the upcoming month and will be charged on the credit card or ACH provided by the client via an auto payment on the due date stated on the invoice.

5.  Acceptable payment methods are: ACH and Credit Card (with surcharge) Client agrees to pay all invoices via the online portal and will be subject to additional fees for any paper invoices required. Paper checks are not accepted, ACH authorization required.

6.  Client shall maintain a credit card that is chargeable and in good standing on record with PROVIDER at all times.

7.  PROVIDER reserves the right to suspend or terminate services and support if Client’s account is not paid in full by the due date stated on the invoice.

8.  Client shall begin payment of this monthly support contract as stated on Client’s first invoice.

9.  Client is responsible for equipment or services approved and/or requested by any staff currently employed by the Client.

10. Any check returned by the Client’s bank or credit card charge which is declined shall be immediately collected upon demand by PROVIDER along with any bank service charges and other documented charges incurred by PROVIDER in the collection of regular dues or other debt.

11. Client agrees to make contract due payments in full each month without deduction or items in dispute.

12. Monthly Agreement dues shall be paid as agreed upon regardless of whether monthly service Agreement invoice has been “received”.

13. Additional Equipment or Service work not included in this monthly service Agreement shall be billed separately.

14. Additional billable items include, but are NOT limited to:

    1.  Additions of hardware, software, network equipment, subscriptions.

    2.  Moving of hardware or software.

    3.  Changes or upgrades in hardware or replacement of defective hardware.

    4.  Support outside of normal business hours.

    5.  E-waste recycling fees (determined at time of disposal at DDS facility).

15. The following applies to late payment and collections.

    1.  A {{late_interest_percent}}% interest charge will be assessed to invoices outstanding for more than 30 days.

    2.  In the event the Client has an invoice on account which remains unpaid over thirty (30) days from the billing date, a finance charge of {{late_finance_charge_monthly_percent}}% per month ({{late_finance_charge_apr_percent}}% APR) will be added.

    3.  All invoices outstanding for greater than 60 days will be referred to a collection agency.

    4.  PROVIDER is NOT responsible for and the Client agrees to any methods collections agency deems appropriate in obtaining compensation for any outstanding balances.

    5.  Client understands that collection agency may use dialing equipment (including prerecorded or artificial voice) and text or email messaging. No claim may be made under the Telephone Consumer Protection Act, 47 U.S.C. 227 for such actions.

16. Invoices in dispute do NOT release the Client of obligation to pay recurring monthly service Agreement.

17. Any billing disputes must be submitted in writing by the Client within sixty (60) days of the date of an invoice, otherwise the Client waives their right to dispute the invoice.

### 11. Suspension of Services

1.  All invoices are invoiced in advance and payments are due as stated on each invoice. The Provider may provide one or more invoices for the services and such invoices may be issued by any combination of Provider and its affiliates. Unpaid services may be disconnected with a five (5) day notice.

2.  PROVIDER reserves the right to determine whether {{late_interest_percent}}% interest charge will be applied or complete suspension or termination of contract shall be exercised if monthly service Agreement is delinquent.

3.  Remainder of monthly service dues will be forfeited in the event another IT service provider modifies, deactivates, uninstalls, or in any way alters the functionality of software or hardware provided to perform functions inherent in this Agreement which result in the termination of this Agreement.

### 12. Reinstatement of Agreement

1.  A fee equal to one month, not including the current month’s dues, of service shall be applied to all accounts deactivated due to non-payment or intended cancellation.

2.  Terms of reinstatement and level of services provided upon reinstatement of canceled or terminated Agreement are at the discretion of PROVIDER.

### 13. Refunds and Returns

1.  All labor charges are non-refundable.

2.  Special order products are non-refundable.

3.  Licensed software is non-refundable.

4.  Returns of equipment are at the sole discretion of Provider.

5.  Refund of any kind of monthly Agreement dues shall be at the sole discretion of Provider.

### 14. Service quality notice process and recourse

1.  If any of the services provided by Provider are of lesser quality than agreed, Client will contact Provider via Certified letter of the problem and desired outcome.

2.  Provider will have 30 days from receipt of the letter to bring the quality of service back to its agreed level.

3.  If for any reason Provider cannot resolve said issues within 30 days and a mutually acceptable plan for resolve is not reached then the Client will have the recourse of reducing the portion of the monthly payment associated with the affected service(s) that are lacking in quality by {{service_quality_reduction_percent}}% until said services are brought back to the agreed level.

4.  The Client understands that the underlying portions of this agreement for the equipment and labor for initial deployment are non‑cancelable regardless of any other changes or issues with other services provided by Provider.

## SECTION D: Third Parties & General Provisions

### 1. Third Party Supplied Equipment

1.  The Client shall have the right to purchase parts and equipment from an outside source if they deem necessary. If parts or equipment purchased by the Client from an outside source are determined to be defective, it is the sole responsibility of the Client to seek warranty claim through the manufacturer.

2.  Any installations or support actions provided by the Client or any party other than PROVIDER for maintenance, software updates, off-site remote monitoring, configuration changes, or other alterations to the network environment or systems hardware without the expressed consent of PROVIDER may result in additional charges (at emergency labor rates) to reverse or resolve issues such actions may cause.

### 2. Provider Supplied Equipment

1.  If Parts or Equipment provided by PROVIDER are found to be defective, warranty claim process may be handled by PROVIDER.

2.  Technician service charges may be applied for both warranty and out-of-warranty items in completing the warranty or replacement process. However, cost of parts deemed “in-warranty” shall not be charged to the Client unless the Client requests a replacement part or equipment in advance of the warranty item being returned by the manufacturer.

### 3. Third Party Access

1.  Any installations or support actions provided by the Client or any party other than PROVIDER for maintenance, software updates, off-site remote monitoring, configuration changes, or other alterations to the network environment or systems hardware without the expressed consent of PROVIDER may result in additional charges (at emergency labor rates) to reverse or resolve issues such actions may cause.

### 4. Assignability

1.  This Agreement shall be binding upon and inure to the benefit of the Provider and its successors and assigns, including any successor by merger, consolidation, acquisition, sale of assets, or other change of control, whether occurring by operation of law or otherwise. Any such successor shall expressly assume all obligations of the Provider under this Agreement.

2.  Client consents to the assignment of this contract by Provider to any other entity without Client's further consent.

### 5. Out of Scope of services & Change Authorization

Parts or upgrades that are deemed “necessary” and that are recommended as part of “repair” or regular maintenance “upkeep” shall be billed separate and above any fees collected as a result of this contract Agreement.

Any and all additional services or equipment upgrades recommended or required for the Client must be addressed and acknowledged with the consent of the designated / responsible Client staff member. This responsible Client staff member shall be designated in the Client information portion of this Agreement.

### 6. Indemnification obligations and force majeure

1.  PROVIDER is not liable or responsible for intrusions, viruses, data, data loss or corruption, hardware or software malfunction.

2.  PROVIDER shall not be liable for delays in performance due to acts of god, fire, flood, acts of terrorism, acts of civil or military authority, inability to obtain or delays in obtaining suitable material or facilities required for performance, or temporary unavailability of qualified personnel, power outages, power surges, or other power issues, cable provider issues, or other causes beyond its reasonable control or failure by Client to provide full and appropriate access to equipment.

3.  Client will indemnify and hold Provider harmless against any third-party claims arising out of Client’s performance under or breach of this Agreement. Client is solely responsible for implementing and monitoring appropriate operational and security procedures and maintaining backups.

4.  Client acknowledges and agrees that the use of any technology includes unavoidable risks and that no technology is 100 percent void of or immune from attack or human error. Client agrees to indemnify, defend, and hold harmless PROVIDER from and against all claims, cause of action, cost, fine or fee, demands, liabilities, damages, losses, expenses, including attorney’s fees and lawsuits which may be asserted against or incurred to PROVIDER by or due to any person not a party to this Agreement for any expense, unintentional or accidental disclosure, misuse, or erasure of data, or any breach of security, loss or damage including, but not limited to, statutory civil damage, personal injury, death and / or property damage, real or personal, arising out of the design, sale, lease, installation, repair, service, dispatch, maintenance, monitoring, recording of communications, operation or no operation of the equipment, whether due to the sole, join or several negligence of PROVIDER or its agents, servants, employees, suppliers, or subcontractors, breach of contract, express or implied, breach of warranty, express or implied, product or strict liability, and / or any claim for contribution or indemnification, whether in contract, tort, or equity.

5.  Notwithstanding anything contained herein to the contrary, this paragraph shall not apply to claims for loss or damage caused directly and solely by the negligence of an employee of PROVIDER while at Client’s premises, provided, however, that this exception shall be limited to the amount of proceeds received from PROVIDER’s insurance policy or UP TO THE FEES ACTUALLY PAID BY CLIENT TO PROVIDER FOR THE SERVICES GIVING RISE TO THE CLAIM DURING THE SIX (6) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO THE CLAIM.

### 7. Disputes

1.  Any claim must be filed within one (1) year after it arises or be forever barred. Provider shall be entitled to attorneys’ fees and expenses to enforce this Agreement or collect amounts due.

2.  Client and PROVIDER each waive any right to a jury trial in connection with any and all disputes arising out of or relating to this Agreement.

3.  In the event of any dispute arising out of or related to this Agreement, the attorney’s fees of the prevailing party in any such dispute shall be paid by the other party.

4.  Notwithstanding any law providing a longer statute of limitations, any claim or cause of action arising out of or related to the Agreement and / or Client’s use of services included in this Agreement must be filed within one (1) year after such claim or cause of action arises, without regard to the date such claim or cause of action was discovered, or such claim or cause of action shall be forever barred and forfeit.

### 8. Injunctive Relief and Equitable Remedies

1.  Client acknowledges and agrees that any breach or threatened breach of this Agreement, including but not limited to the provisions relating to Confidential Information, Intellectual Property, Non‑Solicitation, Non‑Compete, unauthorized access to systems, non‑payment, or misuse of Provider systems or services, would cause Provider irreparable harm for which monetary damages would be an inadequate remedy.

2.  Accordingly, Provider shall be entitled to seek and obtain immediate injunctive relief, specific performance, and other equitable relief, in addition to any other rights or remedies available at law or in equity, without the necessity of proving actual damages and without the requirement of posting any bond, undertaking, or other security.

3.  Client expressly waives any requirement that Provider post a bond or other security as a condition to the granting of injunctive or equitable relief.

### 9. Jurisdiction

1.  If any part of this Agreement is unenforceable, the remainder shall remain in full force and effect.

2.  Any action to enforce this Agreement shall be brought exclusively in the state or federal courts of {{venue}}. Client submits to jurisdiction and waives objections.

3.  The Client further agrees to the additional Terms and Conditions posted at {{msp_legal_url}}

### 10. Limitations of Liability

IN NO EVENT SHALL PROVIDER HAVE ANY LIABILITY TO THE CLIENT OR ANY OTHER PARTY FOR ANY DAMAGES ARISING OUT OF OR RELATED TO THIS AGREEMENT OR USE OR INABILITY TO USE ANY SERVICES PROVIDED BY PROVIDER, INCLUDING ANY CONSEQUENTIAL, EXEMPLARY, SPECIAL, INCIDENTAL, INDIRECT OR PUNITIVE DAMAGES, INCLUDING BUT NOT LIMITED TO, LOSS OR PROFITS, LOST SAVINGS, LOST REVENUE, LOSS OF USE OF EQUIPMENT, LOST DATA, COST OF SUBSTITUTE OR TEMPORARY EQUIPMENT, SERVICES, DOWN-TIME, OR CLAIMS OF CLIENT FOR SUCH DAMAGES, WHETHER THE CLAIMS BE IN CONTRACT, TORT, STRICT LIABILITY, NEGLIGENCE, INDEMNIFICATION OR OTHERWISE, EVEN IF PROVIDER HAS BEEN ADVISED OF SUCH POTENTIAL DAMAGES.

THIS LIMITATION APPLIES TO ALL CAUSE OF ACTION AND OBLIGATIONS IN THE AGGREGATE, INCLUDING WITHOUT LIMITATION, ANY CLAIM OF BREACH OF CONTRACT OR NEGLIGENCE. IN ALL EVENTS NOT PROVIDED BY THIS AGREEMENT AND WHERE PERMITTED BY LAW, PROVIDER WILL BE LIMITED TO CLIENT’S DIRECT DAMAGES IN AN AMOUNT UP TO THE FEES ACTUALLY PAID BY CLIENT TO PROVIDER FOR THE SERVICES GIVING RISE TO THE CLAIM DURING THE SIX (6) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO THE CLAIM. PROVIDER’S ENTIRE LIABILITY AND THE CLIENT’S EXCLUSIVE REMEDIES FOR PROVIDER’S LIABILITY OF ANY KIND, INCLUDING LIABILITY FOR NEGLIGENCE, FOR PERFORMANCE, NON-PERFORMANCE, OR DELAYS IN PERFORMANCE BY PROVIDER UNDER THIS AGREEMENT ARE LIMITED TO THOSE CONTAINED IN THIS AGREEMENT WHERE PERMITTED BY LAW.

EXCEPT AS EXPRESSLY STATED IN THIS AGREEMENT, ALL SERVICES, EQUIPMENT, SOFTWARE, AND DELIVERABLES ARE PROVIDED “AS IS” AND “AS AVAILABLE.” PROVIDER DISCLAIMS ALL OTHER WARRANTIES, EXPRESS, IMPLIED, OR STATUTORY, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT, AND ANY WARRANTY ARISING FROM COURSE OF DEALING OR USAGE OF TRADE. PROVIDER DOES NOT WARRANT THAT SERVICES WILL BE UNINTERRUPTED, ERROR-FREE, OR SECURE, OR THAT ANY SECURITY INCIDENT, DATA LOSS, OR THIRD-PARTY PRODUCT FAILURE WILL BE PREVENTED OR DETECTED.

PROVIDER HAS NO LIABILITY FOR ANY THIRD-PARTY HARDWARE, SOFTWARE, SERVICE, CARRIER, CLOUD PLATFORM, OR AI PRODUCT, OR FOR THE ACTS OR OMISSIONS OF ANY THIRD PARTY, INCLUDING ANY VENDOR WHOSE PRODUCT PROVIDER RESELLS, INSTALLS, CONFIGURES, OR SUPPORTS. CLIENT’S SOLE REMEDY FOR ANY THIRD-PARTY PRODUCT IS AGAINST THE THIRD PARTY UNDER ITS OWN TERMS AND WARRANTIES.

CLIENT’S SOLE AND EXCLUSIVE REMEDY FOR ANY DEFICIENCY IN THE SERVICES IS THE SERVICE QUALITY NOTICE PROCESS SET OUT IN SECTION C (SERVICE QUALITY NOTICE PROCESS AND RECOURSE). ALL CLAIMS SHALL BE BROUGHT ONLY AGAINST PROVIDER AS AN ENTITY, AND CLIENT SHALL NOT BRING ANY CLAIM AGAINST ANY INDIVIDUAL OWNER, OFFICER, EMPLOYEE, OR CONTRACTOR OF PROVIDER.

THE LIMITATIONS IN THIS SECTION APPLY TO PROVIDER AND ITS AFFILIATES, OWNERS, OFFICERS, EMPLOYEES, CONTRACTORS, AND SUPPLIERS; APPLY EVEN IF ANY REMEDY FAILS OF ITS ESSENTIAL PURPOSE; ARE AN ESSENTIAL BASIS OF THE BARGAIN AND OF THE PRICING UNDER THIS AGREEMENT; AND SURVIVE TERMINATION OR EXPIRATION OF THIS AGREEMENT. CLIENT ACKNOWLEDGES THAT PROVIDER IS NOT AN INSURER, THAT PROVIDER’S FEES ARE NOT BASED ON THE VALUE OF CLIENT’S DATA, SYSTEMS, OR BUSINESS, AND THAT CLIENT IS RESPONSIBLE FOR OBTAINING INSURANCE, INCLUDING THE CYBER INSURANCE REQUIRED BY THIS AGREEMENT, TO COVER ANY LOSS EXCEEDING THESE LIMITS.

### 11. Client Use of Artificial Intelligence Products

1.  **Definition.** “AI Products” means any software, service, platform, application, plug-in, browser extension, agent, assistant, chatbot, or feature that uses artificial intelligence, machine learning, large language models, or other generative or automated decision-making technology, including AI features embedded within otherwise-supported software (such as productivity suites, email, practice-management, or line-of-business applications), whether free or paid, that Client or any of its owners, employees, contractors, or agents (collectively, “Client Personnel”) select, enable, access, or use.

2.  **Third-Party Products.** Unless an AI Product is expressly identified as a Provider-supplied service in a written Statement of Work or Schedule signed by both parties, all AI Products are third-party products. Provider does not develop, own, host, operate, train, configure, or control AI Products, and Provider has no visibility into, or control over, how any AI Product collects, processes, stores, retains, shares, or uses data, or how it generates its outputs or takes actions.

3.  **Client Responsibility.** Client is solely responsible for (i) its decision to use, and its Client Personnel’s use of, any AI Product; (ii) reviewing and accepting the AI Product vendor’s terms of service, privacy, security, and data-retention practices; (iii) determining what information is entered into, uploaded to, or made accessible to any AI Product, including Confidential Information, protected health information (“PHI”), payment card data, personally identifiable information, and trade secrets, and including access granted through connectors, integrations, or permissions to Client email, files, or systems; (iv) reviewing and verifying any AI Product output before relying on or acting upon it; (v) any actions taken by an AI Product on Client’s behalf; and (vi) ensuring that its use of AI Products complies with all applicable laws, regulations, and professional obligations, including HIPAA and PCI requirements and obtaining any Business Associate Agreement required from the AI Product vendor.

4.  **No Warranty or Endorsement.** Provider makes no representation or warranty of any kind regarding any AI Product or its output, including its accuracy, completeness, reliability, availability, security, legality, non-infringement, or fitness for a particular purpose. Any installation, configuration, license provisioning, account setup, access management, troubleshooting, or blocking or allowing of an AI Product that Provider performs at Client’s request is an administrative service only, does not constitute a recommendation or endorsement of that AI Product, does not make Provider responsible for the AI Product or its output, and is billable unless expressly included in this Agreement.

5.  **No Duty to Monitor.** Provider has no obligation to monitor, detect, audit, restrict, or prevent the use of AI Products by Client Personnel, including AI Products used without Client’s or Provider’s knowledge, unless Client purchases such a service under a signed Statement of Work or Schedule. Any monitoring, filtering, or blocking tools Provider supplies are an aid only and are not a guarantee that unauthorized use of AI Products will be detected or prevented.

6.  **Release of Liability.** Provider shall have no liability for any loss, damage, claim, fine, penalty, or expense arising out of or related to any AI Product or its use, including disclosure, exposure, or loss of data; security incidents or breaches; inaccurate, incomplete, biased, offensive, or infringing output; actions taken by automated agents; regulatory or compliance violations; or any business, clinical, legal, or financial decision made in reliance on AI Product output.

7.  **Indemnification.** Client shall indemnify, defend, and hold harmless Provider and its affiliates, officers, employees, and subcontractors from and against any and all claims, demands, liabilities, damages, losses, fines, costs, and expenses, including attorneys’ fees, arising out of or related to Client’s or Client Personnel’s use of any AI Product, including any disclosure of PHI or Confidential Information to an AI Product.

8.  **Remediation.** Any security incident, data exposure, or other event arising from Client’s or Client Personnel’s use of an AI Product shall be treated as a cyber event under Section C.6 (Cyber insurance requirement and cyber event remediation payment obligations), and Provider’s services to investigate, contain, or remediate such an event shall be billed to Client accordingly.

### 12. Modification of Agreement

1.  This Agreement may be modified or amended by PROVIDER from time to time. PROVIDER shall provide Client notice of the amendment to the name and email address or mailing address on file with PROVIDER. The current version of this Agreement is always published at {{msp_legal_url}}, and each earlier version remains available there with the date it took effect.

2.  Contract costs are based on the quantity of Managed Devices per month. Additions of quantities outlined in the “services” section may increase or decrease the Agreement’s monthly dues based-upon the exact quantities used, increased, decreased, or services added or deleted. The Contract Agreement will automatically adjust and charge for the total amount of Managed Devices on your network.

3.  Client may NOT amend this Agreement by addition or removal of any words or punctuation without the expressed written consent of BOTH parties in this Agreement.

### 13. Severability

In any event that any of the provisions of this Agreement are held to be invalid or unenforceable in whole or in part, all other provisions will continue to be valid and enforceable with the invalid and unenforceable parts severed from the remainder of this Agreement.

### 14. Agreement Acceptance

Client accepts this Agreement, and acknowledges complete acceptance of all of its terms, by any of the following, whichever occurs first: signing this Agreement; accepting any quote, order, or Statement of Work that references it; paying any invoice that references it; or requesting, receiving, or continuing to receive any services or service work from Provider. A link to this Agreement appears on every quote and invoice issued by Provider, and signature is not required for this Agreement to be binding.

Any ongoing service work, each renewal, each new or added service, and any payment made toward any fee under this Agreement each stand as acceptance of the terms of this Agreement, regardless of circumstance or time-point of signing. Each such act constitutes acceptance of the version of this Agreement published at {{msp_legal_url}} at that time, and Client’s continued receipt of services after an updated version is published constitutes acceptance of the updated version. Client is responsible for reviewing this Agreement at {{msp_legal_url}} before accepting any quote or paying any invoice.

Where the parties elect to sign this Managed Services Agreement, they do so below. The absence of a signature does not affect the validity or enforceability of this Agreement.

#### Provider

**{{msp_legal_name}}**  
{{msp_address}}

By: \\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_

Name: \\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_

Title: \\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_\\_

#### Client

**{{client_legal_name}}**  
{{client_address}}

Accepted by {{signer_name}} on behalf of **{{client_legal_name}}**.

Title: {{signer_title}}

Email: {{signer_email}}`;
