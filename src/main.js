async function translate(text, from, to, {utils}) {
    const q = text.trim();
    if (!q) return "";
    if (!["en", "zh-CHS", "zh_cn"].includes(to) || !["auto", "en", "zh-CHS", "zh_cn"].includes(from))
        return "此有道词典插件支持简体中文和英语互查。";

    const english = to === "en";
    const get = (path, responseType, timeout) => utils.tauriFetch("https://dict.youdao.com/" + path, {
        method: "GET", responseType, timeout, headers: {Referer: "https://www.youdao.com/"}
    });
    const norm = v => String(v || "").trim().toLowerCase().replace(/\s+/g, " ");
    const encoder = new TextEncoder();
    const size = s => encoder.encode(s).length;
    const long = q.length > 65 || /[\r\n\u2028\u2029]/.test(q) || q.split(/\s+/).length > 6;
    const memo = new Map();
    let unavailable = "";
    let failedRequests = 0;
    if (!long) return (await lookup(q, false)).value || "有道未返回与原文匹配的词条，请稍后重试。";

    // 排版换行与段落边界分开处理。先还原原文，再按请求大小切分。
    const output = [];
    for (const part of reflow(q).split(/(\n+)/)) {
        if (!part.trim()) {
            output.push(part);
            continue;
        }
        const results = [];
        for (const piece of chunks(part, 400)) results.push(await translatePiece(piece, 0));
        output.push(results.join(english ? " " : ""));
    }
    return output.join("");

    function reflow(source) {
        const lines = source.replace(/\r\n?|\u2028/g, "\n").replace(/\u2029/g, "\n\n")
            .replace(/\\{1,2}[ \t]*(?=\n)/g, "").split("\n").map(line => line.trim());
        const words = new Set(source.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g));
        const list = /^(?:[-*•▪◦‣]|\d{1,3}[.)、]|\([a-z\d]+\)|#{1,6})\s+/i;
        function keepHyphen(left, right) {
            const a = left[1].toLowerCase(), b = right[0].toLowerCase();
            if (left[2] === "\u00ad") return false;
            if (left[2] === "\u2011" || words.has(a + "-" + b)) return true;
            if (words.has(a + b)) return false;
            if (/^[A-Z]/.test(right[0]) || /[A-Z]{2,}$/.test(left[1])) return true;
            if (/^(based|aware|driven|level|wise|specific|free|scale|shot|stage|term|time|to|of|the|order|weight)$/.test(b)) return true;
            if (/^(in|out|on|off)$/.test(a))
                return /^(context|domain|distribution|place|memory|house|sample|plane|depth|line|policy|device|the|of|demand|site|theory|board|class|network|situ|loop|world|order)$/.test(b);
            if (/^(co|pre|multi)$/.test(a))
                return /^(design|train|process|existing|modal|task|stage|view|scale|teacher|agent|head|model|label|language|domain|channel|resolution|step|token|level|class|objective|gpu|worker|node|core|thread|path|factor)/.test(b);
            return /^(non|self|cross|open|high|low|long|short|well|end|real|fine|large|post|semi|state|zero|few|one|two|domain|task|data|model|hardware|user|scale|time|full|single)$/.test(a);
        }
        const out = [];
        for (const line of lines) {
            const i = out.length - 1;
            const prev = out[i];
            if (!prev || !line || list.test(line)) {
                out.push(line);
                continue;
            }
            const left = prev.match(/([a-z]+)([-\u00ad\u2010\u2011])$/i);
            const right = line.match(/^[a-z]+/i);
            if (left && right) {
                // 优先使用同一文档中已出现的拼写，保留真正的复合词。
                out[i] = prev.slice(0, -1) + (keepHyphen(left, right) ? "-" : "") + line;
                continue;
            }
            const finished = /[.!?。！？:：]["'”’）)\]]*$/.test(prev) &&
                !/\b(?:e\.g|i\.e|Fig|Eq|Dr|et al)\.$/i.test(prev);
            const short = prev.length < 30 && !/[,，;；-]$/.test(prev) &&
                !/\b(?:a|an|the|and|or|at|as|is|for|from|to|by|on|of|in|with|while|which|that|through|using)$/i.test(prev) &&
                (/^[A-Z]/.test(line) || (!/\s/.test(prev) && !/\s/.test(line) && prev.length + line.length < 24));
            if (finished || short) {
                out.push(line);
                continue;
            }
            const tight = /[\u3400-\u9fff，、（(]$/.test(prev) || /^[\u3400-\u9fff，。！？、,.;:)]/.test(line) ||
                /[a-z0-9]-$/i.test(prev);
            out[i] = prev + (tight ? "" : " ") + line;
        }
        return out.join("\n").replace(/\u00ad/g, "");
    }

    // 不在小数点、英文缩写或 UTF-16 代理对中间切开。
    function* chunks(s, limit) {
        let start = 0;
        while (start < s.length) {
            let bytes = 0, end = start, sentence = 0, clause = 0, space = 0;
            while (end < s.length) {
                const ch = String.fromCodePoint(s.codePointAt(end));
                bytes += size(ch);
                if (bytes > limit) break;
                end += ch.length;
                if (/[。！？]/.test(ch) || (/[.!?]/.test(ch) && /\s/.test(s[end]) &&
                    !/\b(?:e\.g|i\.e|Fig|Eq|Dr|et al)\.$/i.test(s.slice(Math.max(start, end - 10), end)))) sentence = end;
                else if (/[，；：、]/.test(ch) || (/[,;:]/.test(ch) && /\s/.test(s[end]))) clause = end;
                else if (/\s/.test(ch)) space = end;
            }
            const stop = end === s.length ? end : sentence || clause || space || end;
            const piece = s.slice(start, stop).trim();
            if (piece) yield piece;
            start = stop;
            while (start < s.length && /\s/.test(s[start])) start++;
        }
    }

    async function translatePiece(piece, depth) {
        if (memo.has(piece)) return memo.get(piece);
        if (!/[a-z\u3400-\u9fff]/i.test(piece)) return piece;
        if (unavailable) return "【" + unavailable + "】" + piece;
        const {value, error} = await lookup(piece, true);
        if (value) {
            const result = english ? value : restoreUnits(piece, value);
            memo.set(piece, result);
            return result;
        }
        // 原文不符或被截断时换用更短的子句。网络错误和限流不触发递归请求。
        if (!error && depth < 2 && size(piece) >= 48) {
            const parts = [];
            for (const sub of chunks(piece, Math.ceil(size(piece) / 2)))
                parts.push(await translatePiece(sub, depth + 1));
            return parts.join(english ? " " : "");
        }
        return "【" + (error || "未译，请重试") + "】" + piece;
    }

    function restoreUnits(source, value) {
        // 有道可能把 3.5B 译为“3.5个”。仅在数值可唯一对应时修复原单位。
        const numbers = source.match(/\d+(?:\.\d+)?/g) || [];
        for (const [, number, unit] of source.matchAll(/\b(\d+(?:\.\d+)?)([KMBT])\b/g)) {
            if (numbers.filter(n => n === number).length !== 1) continue;
            const pattern = new RegExp("(^|[^A-Za-z0-9.])" + number.replace(".", "\\.") +
                "(?:" + unit + "(?![a-z])|(?=个|枚|条|项|参数|令牌))", "gi");
            if (value.match(pattern)?.length === 1)
                value = value.replace(pattern, (_, prefix) => prefix + number + unit);
        }
        return value;
    }

    async function lookup(query, plain) {
        const encoded = encodeURIComponent(query);
        const url = "jsonapi_s?doctype=json&jsonversion=4&q=" + encoded + "&le=en";
        let data, received = false;
        for (let attempt = 0; attempt < 2; attempt++) {
            if (attempt) await new Promise(resolve => setTimeout(resolve, 600));
            let response;
            try { response = await get(url, 2, 9); } catch { continue; }
            if (!response.ok) {
                if (response.status === 414) return {};
                if (response.status === 429 || response.status === 403)
                    unavailable = "有道暂时限制请求，请稍后重试";
                if (unavailable || (response.status < 500 && response.status !== 408)) {
                    const error = unavailable || "有道词典请求失败 HTTP " + response.status;
                    return plain ? {error} : {value: error};
                }
                continue;
            }
            if (!response.data) continue;
            let body;
            try { body = typeof response.data === "string" ? JSON.parse(response.data) : response.data; }
            catch { continue; }
            received = true;
            failedRequests = 0;
            const echoes = [body?.input, body?.fanyi?.input].filter(Boolean);
            if (echoes.length && echoes.every(v => norm(v) === norm(query))) {
                data = body;
                break;
            }
            if (plain) break;
        }

        if (!received && plain) {
            const error = "有道未响应，请稍后重试";
            if (++failedRequests >= 2) unavailable = error;
            return {error};
        }
        const f = data?.fanyi;
        const translated = typeof f?.tran === "string" ? f.tran.trim() : "";
        const correctDirection = !f?.type || String(f.type).endsWith(english ? "2en" : "2zh-CHS");
        if (plain && translated && correctDirection &&
            (english ? /[a-z]/i : /[\u3400-\u9fff]/).test(translated)) return {value: translated};

        const dict = english ? data?.ce : data?.ec;
        const word = dict?.word;
        const explanations = [];
        for (const t of Array.isArray(word?.trs) ? word.trs : []) {
            const meaning = t?.tran || t?.["#text"];
            if (typeof meaning === "string" && meaning.trim())
                explanations.push({trait: t.pos || "", explains: meaning.split("；").filter(Boolean)});
        }
        if (!explanations.length) {
            if (!plain && translated && correctDirection) return {value: translated};
            const entries = data?.web_trans?.["web-translation"];
            const exact = Array.isArray(entries) && entries.find(i => norm(i?.key) === norm(query));
            const meaning = Array.isArray(exact?.trans) && exact.trans.map(i => i?.value).filter(Boolean).slice(0, 5).join("；");
            if (meaning) return {value: meaning};
            if (query.length <= 65 && (!plain || query.split(/\s+/).length <= 4)) {
                try {
                    const r = await get("suggest?num=3&doctype=json&q=" + encoded, 2, 5);
                    const body = typeof r.data === "string" ? JSON.parse(r.data) : r.data;
                    return {value: body?.data?.entries?.find(x => norm(x.entry) === norm(query))?.explain};
                } catch {}
            }
            return {};
        }
        if (plain) return {value: explanations[0].explains[0]};
        const associations = (word.wfs || []).filter(t => t.wf?.value).map(t => t.wf.name + "：" + t.wf.value);
        if (dict.exam_type?.length) associations.push(dict.exam_type.join(" · "));
        const pronunciations = await Promise.all(["us", "uk"].filter(k => word[k + "phone"]).map(async k => {
            const p = {region: k.toUpperCase(), symbol: "/" + word[k + "phone"] + "/"};
            try {
                const audio = await get("dictvoice?audio=" + encodeURIComponent(word["return-phrase"] || query) +
                    "&type=" + (k === "us" ? 2 : 1), 3, 3);
                if (audio.ok && audio.data?.length > 300 && [73, 255, 82].includes(audio.data[0])) p.voice = audio.data;
            } catch {}
            return p;
        }));
        return {value: {pronunciations, explanations, associations}};
    }
}
