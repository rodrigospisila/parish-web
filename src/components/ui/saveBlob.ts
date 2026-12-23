/**
 * Entrega ao navegador um arquivo já gerado (PDF, CSV, .ics, JSON) com o nome
 * dado. O link entra na página antes do clique e o endereço temporário só é
 * liberado depois: o Safari/iPhone começa o download depois do clique e, com o
 * endereço já liberado, não baixava nada.
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
