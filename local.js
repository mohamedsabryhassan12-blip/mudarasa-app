// Keyless ("no key") generators: real extraction, honestly labelled.
const { splitSentences, scoreSentences, keyTerms, shorten, splitParagraphs, groupByHeadings } = window.__a17mods['text'];

export function generateMindmap(blocks, title, lang = 'ar') {
  const root = { label: title || (lang === 'ar' ? 'المحاضرة' : 'Lecture'), children: [] };
  const groups = groupByHeadings(blocks);
  const hasHeadings = groups.some((g) => g.heading && g.heading.trim());
  const scored = scoreSentences(blocks);
  const scoreOf = new Map(scored.map((s) => [s.text, s.score]));

  const addPoints = (node, group, max) => {
    const sents = [];
    for (const b of group.blocks) {
      for (const s of splitSentences(b.text)) {
        if (s.length >= 25) sents.push(s);
      }
    }
    const top = sents.map((s) => ({ s, score: scoreOf.get(s) || 0 }))
      .sort((a, b) => b.score - a.score).slice(0, max)
      .map((x) => shorten(x.s, 72));
    node.children = node.children.concat(top.map((label) => ({ label, children: [] })));
  };

  if (hasHeadings) {
    const lvl = { 1: [], 2: [], 3: [] };
    let current = { 1: null, 2: null, 3: null };
    for (const g of groups) {
      if (!g.heading) {
        const target = current[3] || current[2] || current[1] || root;
        addPoints(target, g, 3);
        continue;
      }
      // depth by heading style: blocks carry h1/h2/h3
      const block = blocks.find((b) => b.type !== 'p' && b.text === g.heading);
      const depth = Math.min(3, block ? Number(block.type[1]) : 1);
      const node = { label: shorten(g.heading, 70), children: [] };
      let parent = root;
      if (depth > 1 && current[depth - 1]) parent = current[depth - 1];
      parent.children.push(node);
      current[depth] = node;
      for (let d = depth + 1; d <= 3; d++) current[d] = null;
      addPoints(node, g, depth >= 3 ? 2 : 3);
    }
  } else {
    // No headings: build branches from paragraph groups, each named by its strongest term.
    const paras = [];
    for (const b of blocks) {
      for (const p of splitParagraphs(b.text)) if (p.length > 40) paras.push(p);
    }
    const chunk = Math.max(1, Math.ceil(paras.length / 6));
    const terms = keyTerms(blocks.map((b) => b.text).join(' '), 80);
    let usedTerms = new Set();
    for (let i = 0; i < paras.length; i += chunk) {
      const part = paras.slice(i, i + chunk).join(' ');
      const local = keyTerms(part, 12).find((t) => !usedTerms.has(t.norm));
      if (local) usedTerms.add(local.norm);
      const label = local ? local.term : shorten(splitSentences(part)[0] || part, 60);
      const node = { label: shorten(label, 60), children: [] };
      const sents = splitSentences(part).filter((s) => s.length >= 30)
        .sort((a, b) => (scoreOf.get(b) || 0) - (scoreOf.get(a) || 0)).slice(0, 3);
      node.children = sents.map((s) => ({ label: shorten(s, 70), children: [] }));
      root.children.push(node);
    }
    root.children = root.children.slice(0, 8);
    if (!root.children.length) {
      root.children = terms.slice(0, 5).map((t) => ({ label: t.term, children: [] }));
    }
  }

  // A branch that just repeats the title adds nothing: lift its children.
  const rootLabel = String(root.label || '').trim();
  if (rootLabel) {
    const dupes = root.children.filter((c) => String(c.label || '').trim() === rootLabel);
    if (dupes.length) {
      root.children = root.children.filter((c) => String(c.label || '').trim() !== rootLabel);
      const lifted = [];
      dupes.forEach((d) => { (d.children || []).forEach((k) => lifted.push(k)); });
      root.children = lifted.concat(root.children);
    }
  }

  // Cap breadth so the map stays readable.
  root.children = root.children.slice(0, 9);
  let count = 0;
  const trim = (node, depth) => {
    count++;
    if (depth >= 3) { node.children = []; return; }
    node.children = node.children.slice(0, 6);
    node.children.forEach((c) => trim(c, depth + 1));
  };
  trim(root, 0);
  return { label: root.label, title: root.label, children: root.children, count };
}

export function countsFor(outputs, dict, lang) {
  return {
    bilingual: outputs.bilingual ? outputs.bilingual.length : 0,
    mindmap: outputs.mindmap ? outputs.mindmap.children.length : 0,
    mcq: outputs.mcq ? outputs.mcq.length : 0,
    summary: outputs.summary ? (outputs.summary.bullets || []).reduce((n, b) => n + b.points.length, 0) : 0,
    essay: outputs.essay ? outputs.essay.length : 0
  };
}
