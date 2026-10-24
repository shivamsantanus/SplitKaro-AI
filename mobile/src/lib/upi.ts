// UPI IDs are payment data: shown in full only inside the edit field, masked everywhere else ("di•••@okaxis").
export function maskUpi(upiId: string) {
  const at = upiId.lastIndexOf('@');
  const local = at > 0 ? upiId.slice(0, at) : upiId;
  const handle = at > 0 ? upiId.slice(at) : '';
  return `${local.slice(0, Math.min(2, Math.max(local.length - 1, 1)))}•••${handle}`;
}
