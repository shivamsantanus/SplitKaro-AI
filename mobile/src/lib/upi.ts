// UPI IDs are payment data: shown in full only inside the edit field, masked everywhere else ("di•••@okaxis").
export function maskUpi(upiId: string) {
  const at = upiId.lastIndexOf('@');
  const local = at > 0 ? upiId.slice(0, at) : upiId;
  const handle = at > 0 ? upiId.slice(at) : '';
  return `${local.slice(0, Math.min(2, Math.max(local.length - 1, 1)))}•••${handle}`;
}

// The web's generateUpiLink (expense-ai/src/lib/upi.ts): NPCI's pay link, which every UPI app on Android handles (Q22).
export function upiPayLink(upiId: string, name: string, amount: number, groupName: string) {
  const params =
    `pa=${encodeURIComponent(upiId)}` +
    `&pn=${encodeURIComponent(name)}` +
    `&am=${amount.toFixed(2)}` +
    `&cu=INR` +
    `&tn=${encodeURIComponent(`SplitKaro: ${groupName}`)}`;
  return `upi://pay?${params}`;
}

// iOS opens these apps bare, as the web does: pre-filled links are unreliable there, so the user pastes the copied ID.
// Each scheme is also in LSApplicationQueriesSchemes (app.json).
export const IOS_UPI_APPS = [
  { id: 'phonepe', name: 'PhonePe', url: 'phonepe://' },
  { id: 'gpay', name: 'Google Pay', url: 'tez://' },
  { id: 'paytm', name: 'Paytm', url: 'paytmmp://' },
] as const;
