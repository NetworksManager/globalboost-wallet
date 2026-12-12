// Cross-check: parse reveal transactions from the GlobalBoost regtest node with
// ordpool-parser (the parser Ordpool uses) and print what it finds.
// usage: node check_ordpool.mjs <path to ordpool-parser package> <decoded tx json files...>
import { createRequire } from 'module';
import fs from 'fs';
const [pkgPath, ...files] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const { InscriptionParserService } = require(pkgPath + '/dist-commonjs/index.js');
for (const f of files) {
  const d = JSON.parse(fs.readFileSync(f, 'utf8'));
  // Core's decoderawtransaction JSON -> Esplora shape.
  const tx = {
    txid: d.txid,
    locktime: d.locktime,
    vin: d.vin.map((i) => ({ txid: i.txid, vout: i.vout, witness: i.txinwitness ?? [], scriptsig: i.scriptSig?.hex ?? '', sequence: i.sequence })),
    vout: d.vout.map((o) => ({ scriptpubkey: o.scriptPubKey.hex, value: Math.round(o.value * 1e8) })),
  };
  const found = InscriptionParserService.parse(tx);
  for (const ins of found) {
    const raw = ins.getDataRaw();
    console.log(JSON.stringify({
      file: f.split('/').pop(),
      id: ins.inscriptionId,
      contentType: ins.contentType,
      bytes: raw.length,
      text: (ins.contentType ?? '').startsWith('text/') ? await ins.getContent() : undefined,
      parents: ins.getParents(),
      delegates: ins.getDelegates ? ins.getDelegates() : undefined,
      metaprotocol: ins.getMetaprotocol ? ins.getMetaprotocol() : undefined,
      metadata: ins.getMetadata(),
      pointer: ins.getPointer(),
    }));
  }
  if (!found.length) console.log(JSON.stringify({ file: f, none: true }));
}
