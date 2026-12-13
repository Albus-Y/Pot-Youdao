async function translate(text, from, to, {utils}) {
    const q = text.trim();
    if (!q) return "";
    if (!["en","zh-CHS","zh_cn"].includes(to) || !["auto","en","zh-CHS","zh_cn"].includes(from))
        return "此有道词典插件支持简体中文和英语互查。";
    const base = "https://dict.youdao.com/";
    const get = (path, responseType, timeout) => utils.tauriFetch(base + path, {
        method: "GET", responseType, timeout, headers: {Referer: "https://www.youdao.com/"}
    });
    const long = q.length > 65 || /[\r\n]/.test(q) || q.split(/\s+/).length > 6;
    if (!long) return lookup(q, false);
    const encoder = new TextEncoder();
    const size = s => encoder.encode(s).length;
    function cut(s, limit) {
        let bytes=0, end=0, sentence=0, clause=0, space=0;
        for (const ch of s) {
            bytes += size(ch);
            if (bytes>limit) break;
            end+=ch.length;
            if (/[。！？]/.test(ch) || (/[.!?]/.test(ch) && /\s/.test(s[end]))) sentence=end;
            else if (/[,;:，；：、]/.test(ch)) clause=end;
            else if (/\s/.test(ch)) space=end;
        }
        if (end===s.length) return end;
        return sentence || clause || space || end;
    }
    let index=0;
    const translations=new Map();
    async function batch(s,limit) {
        const parts=[];
        while (s) {
            const end=cut(s,limit);
            const piece=s.slice(0,end).trim();
            s=s.slice(end).trimStart();
            if (!piece) continue;
            const value=translations.get(piece) || await lookup(piece,true);
            if (value) { translations.set(piece,value); index++; parts.push(value); }
            else if (size(piece)>100) parts.push(await batch(piece,Math.floor(size(piece)/2)));
            else { index++; parts.push("【第"+index+"段未译，请重试】"+piece); }
        }
        return parts.join(to==="en"?" ":"");
    }
    const output=[];
    for (const paragraph of q.replace(/\r\n?/g,"\n").split(/(\n+)/)) {
        if (!paragraph.trim()) output.push(paragraph);
        else output.push(await batch(paragraph.trim(),300));
    }
    return output.join("");

    async function lookup(q,plain) {
        const url = "jsonapi_s?doctype=json&jsonversion=4&q=" + encodeURIComponent(q) + "&le=en";
        const norm = v => String(v || "").trim().toLowerCase().replace(/\s+/g," ");
        async function suggest() {
            try {
                const r=await get("suggest?num=3&doctype=json&q="+encodeURIComponent(q),2,5);
                const entries=JSON.parse(r.data)?.data?.entries;
                return entries?.find(x=>norm(x.entry)===norm(q))?.explain;
            } catch { return undefined; }
        }
        let data;
        for (let attempt=0; attempt<2; attempt++) {
            if (attempt) await new Promise(resolve=>setTimeout(resolve,800));
            let res;
            try { res = await get(url,2,9); } catch { continue; }
            if (!res.ok && ![429,503].includes(res.status)) return plain ? null : "有道词典请求失败 HTTP " + res.status;
            if (!res.ok || !res.data) continue;
            try { data = typeof res.data === "string" ? JSON.parse(res.data) : res.data; } catch {}
            if (data && norm(data.input || data.fanyi?.input)===norm(q)) break;
            if (plain && data && size(q)>100) return null;
            data=undefined;
        }
        if (!data && plain && size(q)>100) return '【有道未响应，请重试】'+q;
        if (!data) return (q.length<=65 && await suggest()) || (plain ? null : "有道未返回与原文匹配的词条，请稍后重试。");
        const dict = to==="en" ? data.ce : data.ec;
        const word = dict?.word;
        const explanations = [];
        for (const t of word?.trs || []) {
            const meaning = t.tran || t["#text"];
            if (typeof meaning==="string" && meaning.trim())
                explanations.push({trait:t.pos || "", explains:meaning.split("；").filter(Boolean)});
        }
        if (!explanations.length) {
            const f=data.fanyi;
            if (f?.tran && (!f.type || f.type.endsWith(to==="en"?"2en":"2zh-CHS"))) return f.tran;
            const exact = data.web_trans?.["web-translation"]?.find(i=>i.key?.toLowerCase()===q.toLowerCase());
            return exact?.trans?.map(i=>i.value).filter(Boolean).slice(0,5).join("；") || (q.length<=65 && await suggest()) || (plain ? null : "有道词典未收录该词条或暂未返回译文。");
        }
        if (plain) return explanations[0].explains[0];
        const associations = (word.wfs||[]).filter(t=>t.wf?.value).map(t=>t.wf.name+"："+t.wf.value);
        if (dict.exam_type?.length) associations.push(dict.exam_type.join(" · "));
        const pronunciations = await Promise.all(["us","uk"].filter(k=>word[k+"phone"]).map(async k=>{
            const p={region:k.toUpperCase(),symbol:"/"+word[k+"phone"]+"/"};
            try {
                const audio=await get("dictvoice?audio="+encodeURIComponent(word["return-phrase"]||q)+"&type="+(k==="us"?2:1),3,3);
                if (audio.ok && audio.data?.length>300 && [73,255,82].includes(audio.data[0])) p.voice=audio.data;
            } catch {}
            return p;
        }));
        return {pronunciations, explanations, associations};
    }
}
