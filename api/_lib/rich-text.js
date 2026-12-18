const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

const WRAP = '(\\S(?:.*?\\S)?)';
const INLINE_RULES = [
    [/\|\|(.+?)\|\|/g, '<span style="background:#1b3a42;border-radius:4px;padding:0 3px">$1</span>'],
    [new RegExp(`\\*\\*\\*${WRAP}\\*\\*\\*`, 'g'), '<strong><em>$1</em></strong>'],
    [new RegExp(`\\*\\*${WRAP}\\*\\*`, 'g'), '<strong>$1</strong>'],
    [new RegExp(`__${WRAP}__`, 'g'), '<u>$1</u>'],
    [new RegExp(`--${WRAP}--`, 'g'), '<s>$1</s>'],
    [new RegExp(`\\*${WRAP}\\*`, 'g'), '<em>$1</em>']
];
const PLAIN_RULES = [
    [/\|\|(.+?)\|\|/g, '$1'],
    [new RegExp(`\\*\\*\\*${WRAP}\\*\\*\\*`, 'g'), '$1'],
    [new RegExp(`\\*\\*${WRAP}\\*\\*`, 'g'), '$1'],
    [new RegExp(`__${WRAP}__`, 'g'), '$1'],
    [new RegExp(`--${WRAP}--`, 'g'), '$1'],
    [new RegExp(`\\*${WRAP}\\*`, 'g'), '$1']
];
const inlineHtml = (text) => INLINE_RULES.reduce((out, [re, to]) => out.replace(re, to), escapeHtml(text));

const parseBlocks = (value) => {
    const blocks = [];
    for (const line of String(value ?? '').replace(/\r\n?/g, '\n').split('\n')) {
        const bullet = /^[ \t]*-[ \t]+(.*\S.*)$/.exec(line);
        const quote = /^[ \t]*>[ \t]+(.*\S.*)$/.exec(line);
        const kind = bullet ? 'list' : quote ? 'quote' : 'plain';
        const text = bullet ? bullet[1].trim() : quote ? quote[1].trim() : line;
        const last = blocks[blocks.length - 1];
        if (last && last.kind === kind) last.items.push(text);
        else blocks.push({ kind, items: [text] });
    }
    return blocks;
};

// Same Discord-style syntax as forms (public/js/forms-core.js), with inline styles for email clients.
export function richTextEmailHtml(value) {
    return parseBlocks(value).map(({ kind, items }) => {
        if (kind === 'list') return `<ul style="margin:6px 0;padding-left:22px">${items.map((item) => `<li style="margin:2px 0">${inlineHtml(item)}</li>`).join('')}</ul>`;
        if (kind === 'quote') return `<div style="margin:6px 0;padding:2px 0 2px 12px;border-left:4px solid #6b7280">${items.map(inlineHtml).join('<br>')}</div>`;
        return items.map(inlineHtml).join('<br>');
    }).join('');
}

export function richTextPlain(value) {
    return parseBlocks(value).map(({ kind, items }) => items.map((item) => {
        const clean = PLAIN_RULES.reduce((out, [re, to]) => out.replace(re, to), item);
        return kind === 'list' ? `- ${clean}` : kind === 'quote' ? `> ${clean}` : clean;
    }).join('\n')).join('\n');
}