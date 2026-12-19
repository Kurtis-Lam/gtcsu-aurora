const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const TRAILING_PUNCT = /[.,;:!?\u3002\uff0c\uff1b\uff1a\uff01\uff1f\u3001]+$/;

const HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*$/;
const HR_RE = /^(?:---+|\*\*\*+|___+)\s*$/;
const FENCE_RE = /^```([a-zA-Z0-9_-]*)\s*$/;
const QUOTE_RE = /^>\s?(.*)$/;
const UL_RE = /^(\s*)[-*•]\s+(.*)$/;
const OL_RE = /^(\s*)\d+[.)]\s+(.*)$/;
const TABLE_SEP_CELL_RE = /^:?-{1,}:?$/;

const INLINE_RE = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+(?:\([^\s<>()]*\)[^\s<>()]*)*)|\b([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b|\*\*\*([^*\n]+?)\*\*\*|\*\*([^*\n]+?)\*\*|~~([^~\n]+?)~~|(?<!\*)\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?!\*)/g;

function safeHref(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    try {
        const parsed = new URL(value);
        if (!SAFE_PROTOCOLS.has(parsed.protocol)) return '';
        if (parsed.protocol === 'mailto:') {
            return /^mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(value) ? value : '';
        }
        return parsed.href;
    } catch {
        return '';
    }
}

function createLink(href, doc) {
    const a = doc.createElement('a');
    a.href = href;
    if (!href.startsWith('mailto:')) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
    }
    return a;
}

function splitBareUrl(raw) {
    let url = raw;
    let trail = '';
    while (url.length) {
        const punct = url.match(TRAILING_PUNCT);
        if (punct) {
            trail = punct[0] + trail;
            url = url.slice(0, -punct[0].length);
            continue;
        }
        if ((url.endsWith(')') && (url.match(/\(/g)?.length || 0) < (url.match(/\)/g)?.length || 0))
            || (url.endsWith(']') && (url.match(/\[/g)?.length || 0) < (url.match(/\]/g)?.length || 0))) {
            trail = url.slice(-1) + trail;
            url = url.slice(0, -1);
            continue;
        }
        break;
    }
    return { url, trail };
}

function appendInline(parent, text, doc, inLink = false) {
    const source = String(text ?? '');
    let cursor = 0;
    const pattern = new RegExp(INLINE_RE.source, 'g');

    for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
        if (match.index > cursor) parent.append(doc.createTextNode(source.slice(cursor, match.index)));

        const [full, code, linkLabel, linkUrl, bareUrl, email, boldItalic, bold, strike, italic] = match;

        if (code !== undefined) {
            const el = doc.createElement('code');
            el.textContent = code;
            parent.append(el);
        } else if (linkLabel !== undefined) {
            const href = inLink ? '' : safeHref(linkUrl);
            if (href) {
                const a = createLink(href, doc);
                appendInline(a, linkLabel, doc, true);
                parent.append(a);
            } else {
                appendInline(parent, linkLabel, doc, inLink);
            }
        } else if (bareUrl !== undefined) {
            if (inLink) {
                parent.append(doc.createTextNode(full));
            } else {
                const { url, trail } = splitBareUrl(bareUrl);
                const href = safeHref(url);
                if (href) {
                    const a = createLink(href, doc);
                    a.textContent = url;
                    parent.append(a);
                    if (trail) parent.append(doc.createTextNode(trail));
                } else {
                    parent.append(doc.createTextNode(full));
                }
            }
        } else if (email !== undefined) {
            const href = inLink ? '' : safeHref(`mailto:${email}`);
            if (href) {
                const a = createLink(href, doc);
                a.textContent = email;
                parent.append(a);
            } else {
                parent.append(doc.createTextNode(full));
            }
        } else if (boldItalic !== undefined) {
            const strong = doc.createElement('strong');
            const em = doc.createElement('em');
            appendInline(em, boldItalic, doc, inLink);
            strong.append(em);
            parent.append(strong);
        } else if (bold !== undefined) {
            const strong = doc.createElement('strong');
            appendInline(strong, bold, doc, inLink);
            parent.append(strong);
        } else if (strike !== undefined) {
            const del = doc.createElement('del');
            appendInline(del, strike, doc, inLink);
            parent.append(del);
        } else if (italic !== undefined) {
            const em = doc.createElement('em');
            appendInline(em, italic, doc, inLink);
            parent.append(em);
        } else {
            parent.append(doc.createTextNode(full));
        }

        cursor = match.index + full.length;
    }

    if (cursor < source.length) parent.append(doc.createTextNode(source.slice(cursor)));
}

function splitTableRow(line) {
    let text = line.trim();
    if (text.startsWith('|')) text = text.slice(1);
    if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);

    const cells = [];
    let current = '';
    let inCode = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\\' && text[i + 1] === '|' && !inCode) {
            current += '|';
            i++;
        } else if (ch === '`') {
            inCode = !inCode;
            current += ch;
        } else if (ch === '|' && !inCode) {
            cells.push(current.trim());
            current = '';
        } else {
            current += ch;
        }
    }
    cells.push(current.trim());
    return cells;
}

function parseTableAlignments(line) {
    if (!line || !line.includes('|')) return null;
    const cells = splitTableRow(line);
    if (!cells.length || !cells.every((cell) => TABLE_SEP_CELL_RE.test(cell))) return null;
    return cells.map((cell) => {
        const left = cell.startsWith(':');
        const right = cell.endsWith(':');
        if (left && right) return 'center';
        if (right) return 'right';
        return 'left';
    });
}

function isTableStart(lines, index) {
    const header = lines[index];
    const separator = lines[index + 1];
    if (!header || !separator || !header.includes('|')) return false;
    const aligns = parseTableAlignments(separator);
    return Boolean(aligns && splitTableRow(header).length >= 1);
}

function parseTable(lines, start, doc) {
    const headers = splitTableRow(lines[start]);
    const aligns = parseTableAlignments(lines[start + 1]) || [];
    const colCount = Math.max(headers.length, aligns.length);
    let i = start + 2;

    const wrap = doc.createElement('div');
    wrap.className = 'ai-md-table-wrap';
    const table = doc.createElement('table');

    const thead = doc.createElement('thead');
    const headRow = doc.createElement('tr');
    for (let c = 0; c < colCount; c++) {
        const th = doc.createElement('th');
        if (aligns[c] && aligns[c] !== 'left') th.style.textAlign = aligns[c];
        appendInline(th, headers[c] ?? '', doc);
        headRow.append(th);
    }
    thead.append(headRow);
    table.append(thead);

    const tbody = doc.createElement('tbody');
    while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i]);
        const tr = doc.createElement('tr');
        for (let c = 0; c < colCount; c++) {
            const td = doc.createElement('td');
            if (aligns[c] && aligns[c] !== 'left') td.style.textAlign = aligns[c];
            appendInline(td, cells[c] ?? '', doc);
            tr.append(td);
        }
        tbody.append(tr);
        i++;
    }
    if (tbody.childNodes.length) table.append(tbody);

    wrap.append(table);
    return { node: wrap, next: i };
}

function matchListItem(line) {
    const ul = line.match(UL_RE);
    if (ul) return { type: 'ul', indent: ul[1].replace(/\t/g, '  ').length, text: ul[2] };
    const ol = line.match(OL_RE);
    if (ol) return { type: 'ol', indent: ol[1].replace(/\t/g, '  ').length, text: ol[2] };
    return null;
}

function parseList(lines, start, doc) {
    const first = matchListItem(lines[start]);
    const root = doc.createElement(first.type);
    const stack = [{ list: root, indent: first.indent, type: first.type, lastLi: null }];
    let i = start;

    while (i < lines.length) {
        const item = matchListItem(lines[i]);
        if (!item) break;

        while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) {
            stack.pop();
        }

        const top = stack[stack.length - 1];
        if (item.indent > top.indent && top.lastLi) {
            const nested = doc.createElement(item.type);
            top.lastLi.append(nested);
            stack.push({ list: nested, indent: item.indent, type: item.type, lastLi: null });
        } else if (item.type !== top.type) {
            if (stack.length === 1) break;
            stack.pop();
            const parent = stack[stack.length - 1];
            const sibling = doc.createElement(item.type);
            if (parent.lastLi) parent.lastLi.append(sibling);
            else parent.list.append(sibling);
            stack.push({ list: sibling, indent: item.indent, type: item.type, lastLi: null });
        }

        const active = stack[stack.length - 1];
        const li = doc.createElement('li');
        appendInline(li, item.text, doc);
        active.list.append(li);
        active.lastLi = li;
        i++;
    }

    return { node: root, next: i };
}

function isBlockStart(lines, index) {
    const line = lines[index];
    if (!line.trim()) return true;
    return FENCE_RE.test(line)
        || HEADING_RE.test(line)
        || HR_RE.test(line)
        || QUOTE_RE.test(line)
        || Boolean(matchListItem(line))
        || isTableStart(lines, index);
}

function renderBlocks(parent, lines, doc) {
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) {
            i++;
            continue;
        }

        if (FENCE_RE.test(line)) {
            i++;
            const codeLines = [];
            while (i < lines.length && !FENCE_RE.test(lines[i])) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < lines.length) i++;
            const pre = doc.createElement('pre');
            const code = doc.createElement('code');
            code.textContent = codeLines.join('\n');
            pre.append(code);
            parent.append(pre);
            continue;
        }

        if (isTableStart(lines, i)) {
            const { node, next } = parseTable(lines, i, doc);
            parent.append(node);
            i = next;
            continue;
        }

        const heading = line.match(HEADING_RE);
        if (heading) {
            const el = doc.createElement(heading[1].length <= 2 ? 'h4' : 'h5');
            appendInline(el, heading[2], doc);
            parent.append(el);
            i++;
            continue;
        }

        if (HR_RE.test(line)) {
            parent.append(doc.createElement('hr'));
            i++;
            continue;
        }

        if (QUOTE_RE.test(line)) {
            const quoteLines = [];
            while (i < lines.length && QUOTE_RE.test(lines[i])) {
                quoteLines.push(lines[i].match(QUOTE_RE)[1]);
                i++;
            }
            const quote = doc.createElement('blockquote');
            renderBlocks(quote, quoteLines, doc);
            parent.append(quote);
            continue;
        }

        if (matchListItem(line)) {
            const { node, next } = parseList(lines, i, doc);
            parent.append(node);
            i = next;
            continue;
        }

        const paraLines = [line];
        i++;
        while (i < lines.length && !isBlockStart(lines, i)) {
            paraLines.push(lines[i]);
            i++;
        }
        const p = doc.createElement('p');
        paraLines.forEach((part, idx) => {
            if (idx > 0) p.append(doc.createElement('br'));
            appendInline(p, part, doc);
        });
        parent.append(p);
    }
}

export function renderMarkdown(content, doc = document) {
    const node = doc.createElement('div');
    node.className = 'ai-text ai-md';
    const normalized = String(content ?? '').replace(/\r\n?/g, '\n');
    renderBlocks(node, normalized.split('\n'), doc);
    return node;
}
