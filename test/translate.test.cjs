// 使用 Pot 的调用约定，模拟有道响应。测试无需联网或安装依赖。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");
const translate = new Function(source + "\nreturn translate;")();

function reply(input, tran = "译文", type = "en2zh-CHS") {
    return {ok: true, data: JSON.stringify({input, fanyi: {input, tran, type}})};
}

async function run(text, respond = q => reply(q), to = "zh-CHS") {
    const calls = [];
    async function tauriFetch(url, options) {
        const parsed = new URL(url);
        const q = parsed.searchParams.get("q");
        calls.push({q, path: parsed.pathname, type: options.responseType});
        return respond(q, calls.length, parsed.pathname);
    }
    const result = await translate(text, "auto", to, {utils: {tauriFetch}});
    return {result, calls, inputs: calls.map(c => c.q)};
}

const lines = [
    "The new research model was developed with",
    "3.5T parameters in a shared training setup. We con-",
    "tinue to study system co-",
    "design for a larger number of jobs running in paral-",
    "lel on several devices. An open-",
    "weight release will include the results."
];
const joined = "The new research model was developed with 3.5T parameters in a shared training setup. " +
    "We continue to study system co-design for a larger number of jobs running in parallel on several devices. " +
    "An open-weight release will include the results.";

test("PDF 换行、反斜杠、软连字符与普通段落使用同一份完整原文", async () => {
    for (const sep of ["\n", "\r\n", "\\\n", "\\\\\r\n", "\u2028"]) {
        const {inputs, result, calls} = await run(lines.join(sep));
        assert.deepEqual(inputs, [joined]);
        assert.equal(result, "译文");
        assert.ok(calls.every(c => c.type === 2 && c.path === "/jsonapi_s"));
    }
    assert.deepEqual((await run("We apply soft hyphenation to the following con\u00ad\ntinuous text.")).inputs,
        ["We apply soft hyphenation to the following continuous text."]);
});

test("保留段落、列表以及文内已有的复合词拼写", async () => {
    const {inputs, result} = await run("An edge-case may appear again as an edge-\ncase.\n\n1. First item\n2. Second item");
    assert.deepEqual(inputs, ["An edge-case may appear again as an edge-case.", "1. First item", "2. Second item"]);
    assert.equal(result, "译文\n\n译文\n译文");
});

test("窄栏换行合并短句，兼顾普通单词和复合词", async () => {
    const input = "We use a model with\n8B parameters for in-\nference and in-\ncontext learning.";
    const {inputs} = await run(input);
    assert.deepEqual(inputs, ["We use a model with 8B parameters for inference and in-context learning."]);
});

test("量级仅在数值唯一且对应位置明确时修复，保留已经换算的单位", async () => {
    const q = "The baseline has 3.5T parameters, 42B active parameters and a 4M-token window.";
    assert.equal((await run(q, s => reply(s, "共有3.5个参数，42B激活，窗口为4m令牌。"))).result,
        "共有3.5T个参数，42B激活，窗口为4M令牌。");
    assert.equal((await run(q, s => reply(s, "共有3.5万亿个参数。"))).result, "共有3.5万亿个参数。");
});

test("原文回显不符时按子句恢复，不接受无关的词条或译文", async () => {
    const original = "Every process is ready to start and the final results are available for review.";
    const {inputs, result} = await run(original, (q, i) => i === 1 ? reply("unrelated", "错误") : reply(q));
    assert.ok(inputs.length > 1);
    assert.equal(inputs.slice(1).join(" "), original);
    assert.equal(result, "译文".repeat(inputs.length - 1));
});

test("长文分块保持顺序，不切开小数、表情符号或中英文字符", async () => {
    const text = Array.from({length: 26}, (_, i) => "Trial " + i + " produced 2.75 units of output.").join(" ");
    const {inputs} = await run(text);
    assert.equal(inputs.join(" "), text);
    assert.ok(inputs.every(s => Buffer.byteLength(s) <= 400 && s.endsWith("output.")));
    const zh = Array.from({length: 30}, (_, i) => "这是第" + i + "组中文数据🧭，用于测试长段落。").join("");
    const r = await run(zh, s => reply(s, "Result.", "zh-CHS2en"), "en");
    assert.equal(r.inputs.join(""), zh);
    assert.equal(r.result, r.inputs.map(() => "Result.").join(" "));
});

test("限流后保留原文，不放大请求次数", async () => {
    const {result, calls} = await run(joined + "\n\n" + joined, () => ({ok: false, status: 429}));
    assert.equal(calls.length, 1);
    assert.equal(result.split(joined).length, 3);
    assert.match(result, /限制请求/);
});

test("临时网络错误后重试同一段，不把单词或子句打散", async () => {
    const {inputs, result} = await run(joined, (q, n) => {
        if (n === 1) throw new Error("timeout");
        return reply(q);
    });
    assert.deepEqual(inputs, [joined, joined]);
    assert.equal(result, "译文");
});

test("单词查词保留音标和发音，长文中的词条只返回文本", async () => {
    const dict = (q, i, url) => url === "/dictvoice"
        ? {ok: true, data: Array(500).fill(73)}
        : {ok: true, data: {input: q, ec: {word: {trs: [{tran: "树"}], usphone: "triː", ukphone: "triː"}}}};
    const {result, calls} = await run("tree", dict);
    assert.equal(result.explanations[0].explains[0], "树");
    assert.equal(result.pronunciations.length, 2);
    assert.equal(calls.filter(c => c.type === 3).length, 2);
    const multi = await run("tree\n\ntree", dict);
    assert.equal(multi.result, "树\n\n树");
    assert.equal(multi.calls.length, 1);
});
