# Doctor, your Assistant, from Cell Health

Prototype, not for patients. Doctor-to-doctor second opinions across specialties.

- Logins are made by the administrator only; there is no self sign-up.
- Cases are stored on the project's own server and are visible only to signed-in doctors.
- This page holds no passwords, secret keys or test logins.
- AI groundwork: on a case, the specialist can press "Prepare AI groundwork". The server reads the reports and notes and drafts a summary, red and amber points, a draft answer and sources. Only that specialist sees the draft; they check, change and sign it. The AI key stays on the server.
- Hospital records (27 Dec 2026): on Ask a specialist, a doctor can bring in a FHIR R4 file (ABDM health record, JSON) or an HL7 v2 lab result. The phone reads it itself (interop.js) and sends it nowhere; the name, ABHA number, phone, address and date of birth are left out. A signed opinion can be downloaded as a FHIR document in the ABDM (NRCeS) OPConsultRecord format. Made-up sample files: samples/.
- Lab results, urgent flags (27 Dec 2026): a result the lab itself marked critical, or one past the written critical-value table for adults (Mayo Clinic Laboratories list, DRAFT for approval, in interop.js), is marked URGENT and becomes a red point for the specialist. It backs up the lab's own phone call; it never replaces it. The AI groundwork also reads these results.
- Scan files (27 Dec 2026): Reports has "Scan file from PACS or CD (DICOM)". The phone turns each DICOM file into one JPEG picture (middle picture of a series) and sends only that picture; the name, ID, birth date and hospital are never read. Uses dicom-parser (MIT licence, dicom-parser.min.js). An ABDM imaging record (FHIR ImagingStudy) is described in the case; the pictures stay in the hospital PACS. Made-up sample DICOMs: samples/.
