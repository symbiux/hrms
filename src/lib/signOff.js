// Sign-off text on documents, set by each company in Settings → Sign-off on documents.
//
// A company can write its own closing words, for example "Yours sincerely,"
// or "Best regards,". {company} in the text is replaced with the company's
// name when the document is made. An empty box means "use the default below".
//
//   letter  – the closing lines on HR letters (offer, experience and so on).
//             The first line is printed normally, the lines after it in bold,
//             then the signature line and the signatory's name.
//   email   – the closing lines of the payslip email sent to staff.
//   payslip – the small note at the bottom of every salary slip PDF.

export const SIGN_OFF_DEFAULTS = {
  letter: 'Yours sincerely,\nFor {company}',
  email: 'Warm regards,\nHR Team, {company}',
  payslip: 'This is a computer-generated salary slip and does not require a signature.',
};

// Which settings column holds each kind of sign-off.
export const SIGN_OFF_COLUMNS = { letter: 'sign_off_letter', email: 'sign_off_email', payslip: 'sign_off_payslip' };

/** The sign-off a company chose (or the default), still with {company} in it. */
export function signOffTemplate(settings = {}, kind = 'letter') {
  const own = String(settings?.[SIGN_OFF_COLUMNS[kind]] ?? '').trim();
  return own || SIGN_OFF_DEFAULTS[kind];
}

/** Put the company's name in place of {company}. Returns the finished text. */
export function fillSignOff(template, company) {
  return String(template || '').replace(/\{company\}/g, company || '').replace(/[ \t]+$/gm, '').trim();
}

/** The finished sign-off for one kind of document, ready to print. */
export function signOffText(settings, kind, company) {
  return fillSignOff(signOffTemplate(settings, kind), company);
}
