// Leer comprobantes y tickets desde una foto o captura.
// Usa Tesseract.js, que reconoce el texto en el mismo celular: la imagen no se sube a ningún lado y no tiene costo.
(function () {
  let loading = null;
  function loadTesseract() {
    if (window.Tesseract) return Promise.resolve();
    if (loading) return loading;
    loading = new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
      s.onload = ok; s.onerror = () => { loading = null; fail(new Error('No pude cargar el lector de comprobantes. Revisá tu conexión.')); };
      document.head.appendChild(s);
    });
    return loading;
  }

  // PDF: usamos pdf.js (gratis, corre en el celu)
  let pdfLoading = null;
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve();
    if (pdfLoading) return pdfLoading;
    pdfLoading = new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; ok(); };
      s.onerror = () => { pdfLoading = null; fail(new Error('No pude cargar el lector de PDF. Revisá tu conexión.')); };
      document.head.appendChild(s);
    });
    return pdfLoading;
  }
  // Devuelve el texto de la primera página (armando las líneas por posición) y la página dibujada por si hay que leerla como imagen
  async function readPdf(file) {
    await loadPdfJs();
    const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    const page = await pdf.getPage(1);
    const tc = await page.getTextContent();
    const rows = [];
    tc.items.forEach(it => {
      if (!it.str || !it.str.trim()) return;
      const y = Math.round(it.transform[5]), x = it.transform[4];
      let r = rows.find(r => Math.abs(r.y - y) <= 3);
      if (!r) rows.push(r = { y, parts: [] });
      r.parts.push({ x, s: it.str });
    });
    rows.sort((a, b) => b.y - a.y);
    const text = rows.map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join(' ').replace(/\s+/g, ' ').trim()).join('\n');
    return { text, page };
  }
  async function pdfToCanvas(page) {
    const vp0 = page.getViewport({ scale: 1 }), k = Math.min(3, 1800 / Math.max(vp0.width, vp0.height));
    const vp = page.getViewport({ scale: k }), c = document.createElement('canvas');
    c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    return c;
  }

  // Achica la imagen y la pasa a gris para que se lea mejor y más rápido
  function prep(file) {
    return new Promise((ok, fail) => {
      const img = new Image(), url = URL.createObjectURL(file);
      img.onload = () => {
        const max = 1800, k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
        const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
        let sum = 0; for (let i = 0; i < p.length; i += 4) { const g = p[i] * 0.299 + p[i + 1] * 0.587 + p[i + 2] * 0.114; p[i] = p[i + 1] = p[i + 2] = g; sum += g; }
        // Capturas en modo oscuro: invertimos para que quede texto oscuro sobre fondo claro
        if (sum / (p.length / 4) < 110) for (let i = 0; i < p.length; i += 4) { p[i] = p[i + 1] = p[i + 2] = 255 - p[i]; }
        x.putImageData(d, 0, 0); URL.revokeObjectURL(url); ok(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); fail(new Error('No pude abrir esa imagen.')); };
      img.src = url;
    });
  }

  const MESES = { ene: 1, feb: 2, mar: 3, abr: 4, may: 5, jun: 6, jul: 7, ago: 8, sep: 9, set: 9, oct: 10, nov: 11, dic: 12 };
  const norm = s => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

  function findDate(t) {
    const n = norm(t), now = new Date();
    let m = n.match(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})\b/);
    if (m) { let y = +m[3]; if (y < 100) y += 2000; if (+m[2] >= 1 && +m[2] <= 12 && +m[1] <= 31) return y + '-' + p2(m[2]) + '-' + p2(m[1]); }
    m = n.match(/\b(\d{1,2})\s*(?:de\s+)?(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]*\.?(?:\s*(?:de\s+)?(\d{4}))?/);
    if (m) { const y = m[3] ? +m[3] : now.getFullYear(); return y + '-' + p2(MESES[m[2]]) + '-' + p2(m[1]); }
    if (/\bhoy\b/.test(n)) return today();
    if (/\bayer\b/.test(n)) { const d = new Date(Date.now() - 864e5); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
    return null;
  }

  // Busca montos con formato argentino y elige el más probable
  function findAmount(t) {
    const lines = t.split('\n'), cands = [];
    const re = /(?:\$|ars|ar\$)?\s*(\d{1,3}(?:[.\s]\d{3})+(?:,\d{1,2})?|\d+,\d{1,2}|\d{4,9})(?![\d\/])/gi;
    lines.forEach((l, i) => {
      const nl = norm(l);
      if (/cuit|cuil|cbu|cvu|alias|operaci|transacci|n[°ºo]\s|nro|tel|dni|codigo|referencia|ticket n|factura n|caja|terminal|lote|cupon/.test(nl)) return;
      let m; re.lastIndex = 0;
      while ((m = re.exec(l))) {
        const raw = m[1].replace(/\s/g, '.');
        const v = parseMoney(raw);
        if (!v || v < 1 || v > 1e9) continue;
        if (/^\d{4}$/.test(raw) && v >= 1990 && v <= 2100) continue; // parece un año
        let score = 0;
        if (/\$/.test(m[0])) score += 3;
        if (/,\d{2}$/.test(raw)) score += 1;
        const ctx = norm((lines[i - 1] || '') + ' ' + l);
        if (/total|monto|importe|pagaste|transferiste|enviaste|recibiste|te transfiri|te envi|cobraste|a pagar|abonaste|valor/.test(ctx)) score += 4;
        if (/subtotal|descuento|iva|propina|vuelto|saldo|disponible|ahorro|cuota de/.test(ctx)) score -= 3;
        cands.push({ v, score, i });
      }
    });
    if (!cands.length) return 0;
    cands.sort((a, b) => b.score - a.score || b.v - a.v);
    return cands[0].v;
  }

  const INC = /recibiste|te transfiri|te envio|te enviaron|te pagaron|transferencia recibida|dinero recibido|acreditamos|se acredit|acreditacion|ingreso de dinero|cobraste|cobro recibido|deposito recibido|reintegro|devolucion|te devolvimos|haberes|sueldo|pago de nomina/;
  const EXP = /pagaste|enviaste|transferiste|transferencia enviada|compra|comprobante de pago|pago realizado|pago exitoso|debito|debitamos|factura|ticket|total a pagar|abonaste|consumo|retiro|extraccion|cargaste|recarga/;

  function findKind(t, me) {
    const n = norm(t);
    if (me) {
      const nm = norm(me).trim();
      const lines = n.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        // Si la línea es solo la etiqueta ("Para"), el nombre está en la siguiente
        const who = /^(para|destinatario|a|beneficiario|de|origen|remitente|desde)\s*:?$/.test(l) ? (lines[i + 1] || '') : l;
        if (/^(para|destinatario|a\b|beneficiario)/.test(l) && who.includes(nm)) return 'inc';
        if (/^(de\b|origen|remitente|desde)/.test(l) && who.includes(nm)) return 'exp';
      }
    }
    const i = INC.test(n), e = EXP.test(n);
    if (i && !e) return 'inc';
    if (e && !i) return 'exp';
    if (i && e) return n.search(INC) < n.search(EXP) ? 'inc' : 'exp';
    return 'exp';
  }

  // Comercio o persona: la línea después de "Para"/"De"/"Comercio", o la primera línea con letras
  function findWho(t, kind) {
    const lines = t.split('\n').map(l => l.trim()).filter(Boolean);
    const key = kind === 'inc' ? /^(de|origen|remitente|desde)\b/i : /^(para|destinatario|comercio|beneficiario|a)\b/i;
    for (let i = 0; i < lines.length; i++) {
      if (key.test(norm(lines[i]))) {
        const rest = lines[i].replace(/^\S+\s*:?\s*/, '').trim();
        const cand = rest.length > 2 ? rest : lines[i + 1] || '';
        if (/[a-záéíóúñ]{3,}/i.test(cand)) return clean(cand);
      }
    }
    const first = lines.find(l => /[a-záéíóúñ]{3,}/i.test(l) && !/comprobante|mercado pago|transferencia|pagaste|recibiste|enviaste|\d{2}:\d{2}/i.test(l));
    return first ? clean(first) : '';
  }
  const clean = s => s.replace(/[^\wáéíóúñü .,&'-]/gi, '').replace(/\s+/g, ' ').trim().slice(0, 40);

  const CATK = [
    ['super', /coto|carrefour|\bdia\b|jumbo|disco|\bvea\b|changomas|chango mas|walmart|la anonima|supermercado|super\b|mayorista|vital|makro|diarco|maxiconsumo|autoservicio|almacen|verduleria|carniceria/],
    ['delivery', /rappi|pedidosya|pedidos ya|delivery/],
    ['subs', /netflix|spotify|disney|hbo|\bmax\b|prime video|amazon prime|youtube|apple\.com|google one|icloud|paramount|star\+|crunchyroll|chatgpt|openai/],
    ['servicios', /edenor|edesur|metrogas|naturgy|aysa|\babsa\b|personal|movistar|claro|telecentro|fibertel|flow|directv|telecom|camuzzi|litoral gas|municipalidad|abl|arba|expensas/],
    ['transp', /ypf|shell|axion|puma|sube|uber|cabify|didi|peaje|estacionamiento|parking|combustible|nafta/],
    ['salud', /farmacity|farmacia|osde|swiss medical|galeno|medife|hospital|clinica|laboratorio|odontolog/],
    ['cafe', /cafe|coffee|starbucks|havanna|bonafide|cafeteria/],
    ['kiosco', /kiosco|maxikiosco|drugstore/],
    ['comida', /restaurant|resto|parrilla|pizzeria|pizza|burger|mcdonald|mc donald|mostaza|burger king|sushi|empanadas|rotiseria|bar\b/],
    ['salidas', /cine|cinemark|hoyts|teatro|boliche|cerveceria|entradas|passline|ticketek/],
    ['ropa', /zara|adidas|nike|puma store|dexter|grimoldi|ropa|indumentaria|vans|topper/],
    ['ocio', /steam|playstation|xbox|nintendo|epic games|juego/],
    ['hogar', /easy|sodimac|ferreteria|pintureria|mueble|hogar|bazar|lavanderia/],
  ];
  function findCat(t) { const n = norm(t); for (const [id, re] of CATK) if (re.test(n)) return id; return 'otros'; }

  function setStatus(txt, err) {
    const el = $('#scs'); if (!el) return;
    el.style.display = txt ? '' : 'none'; el.style.color = err ? 'var(--bad)' : ''; el.textContent = txt || '';
  }

  window.scanReceipt = async function (inp) {
    const f = inp.files && inp.files[0]; inp.value = ''; if (!f) return;
    try {
      let t = '', source = null;
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      if (isPdf) {
        setStatus('Abriendo el PDF…');
        const r = await readPdf(f);
        t = r.text;
        // PDF escaneado (sin texto adentro): lo leemos como imagen
        if (t.replace(/\s/g, '').length < 20) source = await pdfToCanvas(r.page);
      } else if (!/^image\//.test(f.type)) {
        throw new Error('Ese tipo de archivo no lo puedo leer. Usá una foto, una captura o un PDF.');
      } else source = await prep(f);
      if (source) {
        setStatus('Cargando el lector… (la primera vez tarda un poco)');
        await loadTesseract();
        setStatus('Leyendo el comprobante… 0%');
        const r = await Tesseract.recognize(source, 'spa', { logger: m => { if (m.status === 'recognizing text') setStatus('Leyendo el comprobante… ' + Math.round(m.progress * 100) + '%'); } });
        t = r.data.text || '';
      }
      if (!M.myName && /para|de\s*\n|destinatario|origen/i.test(t) && /transfer/i.test(t)) {
        const n = await dlg({ title: '¿Cómo figura tu nombre en los comprobantes?', msg: 'Así sé si una transferencia la mandaste vos (gasto) o te la mandaron a vos (ingreso). Lo pregunto una sola vez.', input: 1, def: '', ok: 'Guardar', cancel: 'Saltar' });
        if (n && n.trim()) { M.myName = n.trim(); save(); }
      }
      const amt = findAmount(t), date = findDate(t), k = findKind(t, M.myName), who = findWho(t, k);
      setKind(k);
      if (amt) $('#a').value = fmtN(amt).replace(/,00$/, '');
      if (date) $('#d').value = date;
      if (who) $('#n').value = who;
      if (k === 'exp') { pick(findCat(who + '\n' + t)); pay = 'dig'; payChips(); $('#h').checked = false; }
      prevU();
      const ok = [amt ? 'monto' : null, date ? 'fecha' : null, who ? 'detalle' : null].filter(Boolean);
      setStatus(ok.length
        ? '✅ Leí ' + ok.join(', ') + ' y lo marqué como ' + (k === 'inc' ? 'ingreso' : 'gasto') + '. Revisá que esté bien antes de guardar.'
        : 'No pude leer los datos de esta imagen. Probá con una captura más nítida o cargalo a mano.', !ok.length);
    } catch (e) {
      setStatus(e.message || 'No pude leer el comprobante.', true);
    }
  };
})();
