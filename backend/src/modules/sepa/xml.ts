/**
 * Adeudos directos SEPA (esquema CORE) en el formato ISO 20022 pain.008.001.02 que aceptan los bancos españoles.
 * Un bloque de pago por tipo de secuencia (FRST el primer cargo de cada mandato, RCUR los siguientes).
 */
export type XmlItem = { endToEndId: string; amount: string; mandateRef: string; signedOn: string; debtorName: string; debtorIban: string; concept: string; sequence: string };
export type XmlBatch = { messageId: string; createdAt: Date; collectionDate: string; creditorName: string; creditorId: string; creditorIban: string; items: XmlItem[] };

/** El juego de caracteres SEPA es limitado: se quitan tildes y se sustituye lo demás por espacios. */
export const sepaText = (s: string, max: number) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ñ/g, 'n').replace(/Ñ/g, 'N').replace(/[^A-Za-z0-9/\-?:().,'+ ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) || '-';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const sum = (items: XmlItem[]) => (items.reduce((a, i) => a + Math.round(Number(i.amount) * 100), 0) / 100).toFixed(2);

export function buildPain008(b: XmlBatch): string {
  const groups = ['FRST', 'RCUR'].map((seq) => [seq, b.items.filter((i) => i.sequence === seq)] as const).filter(([, l]) => l.length);
  const parties = (nm: string, iban: string) => `<Nm>${esc(sepaText(nm, 70))}</Nm></Dbtr><DbtrAcct><Id><IBAN>${iban}</IBAN></Id></DbtrAcct>`;
  const pmts = groups.map(([seq, list]) => `
    <PmtInf>
      <PmtInfId>${esc(b.messageId)}-${seq}</PmtInfId><PmtMtd>DD</PmtMtd><BtchBookg>true</BtchBookg><NbOfTxs>${list.length}</NbOfTxs><CtrlSum>${sum(list)}</CtrlSum>
      <PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><LclInstrm><Cd>CORE</Cd></LclInstrm><SeqTp>${seq}</SeqTp></PmtTpInf>
      <ReqdColltnDt>${b.collectionDate}</ReqdColltnDt>
      <Cdtr><Nm>${esc(sepaText(b.creditorName, 70))}</Nm></Cdtr><CdtrAcct><Id><IBAN>${b.creditorIban}</IBAN></Id></CdtrAcct>
      <CdtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></CdtrAgt><ChrgBr>SLEV</ChrgBr>
      <CdtrSchmeId><Id><PrvtId><Othr><Id>${esc(b.creditorId)}</Id><SchmeNm><Prtry>SEPA</Prtry></SchmeNm></Othr></PrvtId></Id></CdtrSchmeId>${list.map((i) => `
      <DrctDbtTxInf>
        <PmtId><EndToEndId>${esc(sepaText(i.endToEndId, 35))}</EndToEndId></PmtId><InstdAmt Ccy="EUR">${i.amount}</InstdAmt>
        <DrctDbtTx><MndtRltdInf><MndtId>${esc(sepaText(i.mandateRef, 35))}</MndtId><DtOfSgntr>${i.signedOn}</DtOfSgntr></MndtRltdInf></DrctDbtTx>
        <DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt>
        <Dbtr>${parties(i.debtorName, i.debtorIban)}
        <RmtInf><Ustrd>${esc(sepaText(i.concept, 140))}</Ustrd></RmtInf>
      </DrctDbtTxInf>`).join('')}
    </PmtInf>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.008.001.02" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <CstmrDrctDbtInitn>
    <GrpHdr>
      <MsgId>${esc(b.messageId)}</MsgId><CreDtTm>${b.createdAt.toISOString().slice(0, 19)}</CreDtTm><NbOfTxs>${b.items.length}</NbOfTxs><CtrlSum>${sum(b.items)}</CtrlSum>
      <InitgPty><Nm>${esc(sepaText(b.creditorName, 70))}</Nm></InitgPty>
    </GrpHdr>${pmts}
  </CstmrDrctDbtInitn>
</Document>
`;
}
