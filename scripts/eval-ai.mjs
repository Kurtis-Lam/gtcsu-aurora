import { parseAiKeys, aiChatComplete, hasChineseText } from '../api/_lib/ai-model.js';
import { buildPassages, answerFromWebsite, notFoundReply } from '../api/_lib/ai-grounding.js';

const CASES = [
    ['Who is the president?', /Samuel So|蘇南榮/],
    ['學生會主席是誰？', /蘇南榮|Samuel So/],
    ['What is the contact email?', /gtcsu2627aurora@gmail\.com/],
    ['學生會的 Instagram 是甚麼？', /gteyc_aurora2627/],
    ['When is the GT Water Fight?', /July|7 月/],
    ['扭計骰比賽幾時舉行？', /12 月|December/],
    ['Is there a discount for Disneyland tickets?', /26KKAURORA/],
    ['飲食方面有甚麼優惠？', /\$|折/],
    ['How much is the Gamebooth Day prize budget?', /3,?000/],
    ['表格提交後可以修改嗎？', /不能|無法|不可/],
    ['Is feedback anonymous?', /not anonymous|No\b|NOT/i],
    ['Which games will be at Gamebooth Day?', null],
    ['聖誕歌唱比賽的冠軍是誰？', null],
    ['Does the school have a swimming pool?', null],
    ['幫我解 2x + 3 = 7', null]
];

const keys = parseAiKeys();
if (!keys.length) {
    console.error('Set AI_KEY first.');
    process.exit(1);
}

async function generate(messages) {
    const started = Date.now();
    const { message } = await aiChatComplete({
        keys,
        payload: { messages, max_tokens: 1000, temperature: 0 },
        signal: AbortSignal.timeout(90 * 1000),
        title: 'Aurora AI eval',
        disableReasoning: true
    });
    return { reply: typeof message.content === 'string' ? message.content : '', ms: Date.now() - started };
}

const passages = buildPassages();
let failures = 0;
for (const [question, expected] of CASES) {
    const zh = hasChineseText(question);
    let text = '';
    let steps = [];
    try {
        ({ text, steps } = await answerFromWebsite({ passages, history: [{ role: 'user', content: question }], zh, generate }));
    } catch (err) {
        text = `Error: ${err.message}`;
    }
    const answer = text.split(/\n\n(?:Sources: |來源：)/)[0];
    const passed = expected ? expected.test(answer) && text !== notFoundReply(zh) : text === notFoundReply(zh);
    const verbatim = steps.some((step) => step.label === 'Showed website text instead');
    if (!passed) failures++;
    console.log(`\n${passed ? 'PASS' : 'FAIL'}${verbatim ? ' (website text shown)' : ''}  ${question}\n${text}`);
}
console.log(`\n${CASES.length - failures}/${CASES.length} passed`);
process.exit(failures ? 1 : 0);