window.addEventListener("DOMContentLoaded", event => {
    let index = null;
    let lookup = null;
    let queuedTerm = null;
    let queuedDoNotAddState = false;
    let origContent = null;

    const form = document.getElementById("search");
    const input = document.getElementById("search-input");

    // Chinese support: Lunr's default tokenizer/trimmer cannot handle CJK text.
    // Index Chinese as overlapping bigrams and query with wildcard prefixes.
    function tokenizeChinese(obj, metadata) {
        if (obj === undefined || obj === null) return [];
        const str = (typeof obj === "string" ? obj : obj.toString()).toLowerCase();
        const out = [];
        let idx = 0, m;
        const re = /[\u4e00-\u9fff]+|[^\u4e00-\u9fff\s\-]+/g;
        while ((m = re.exec(str))) {
            const seg = m[0];
            const start = m.index;
            if (/^[\u4e00-\u9fff]+$/.test(seg)) {
                if (seg.length === 1) {
                    out.push(new lunr.Token(seg, { position: [start, seg.length], index: idx++ }));
                } else {
                    for (let j = 0; j < seg.length - 1; j++) {
                        out.push(new lunr.Token(seg.slice(j, j + 2), { position: [start + j, 2], index: idx++ }));
                    }
                }
            } else {
                for (const t of lunr.tokenizer(seg, { position: [start, seg.length], index: idx })) {
                    out.push(t);
                    idx++;
                }
            }
        }
        return out;
    }

    function expandQuery(term) {
        if (!term) return term;
        // Use AND semantics for Chinese bigrams so all parts must match,
        // avoiding overly broad results from Lunr's default OR behavior.
        return term.trim().toLowerCase().replace(/[\u4e00-\u9fff]+/g, seg => {
            if (seg.length === 1) return "+" + seg;
            const grams = [];
            for (let i = 0; i < seg.length - 1; i++) grams.push("+" + seg.slice(i, i + 2));
            return grams.join(" ");
        });
    }

    form.addEventListener("submit", function(event) {
        event.preventDefault();

        let term = input.value.trim();
        if (!term) {
            return;
        }
        startSearch(term, false);
    }, false);

    if (history.state && history.state.type == "search") {
        startSearch(history.state.term, true);
    }

    window.addEventListener("popstate", function(event) {
        if (event.state && event.state.type == "search") {
            startSearch(event.state.term, true);
        }
        else if (!event.state && origContent) {
            let target = document.querySelector(".main-inner");
            while (target.firstChild) {
                target.removeChild(target.firstChild);
            }

            for (let node of origContent) {
                target.appendChild(node);
            }
            origContent = null;
        }
    }, false);

    function startSearch(term, doNotAddState) {
        input.value = term;
        form.setAttribute("data-running", "true");
        if (index) {
            search(term, doNotAddState);
        }
        else if (queuedTerm) {
            queuedTerm = term;
            queuedDoNotAddState = doNotAddState;
        }
        else {
            queuedTerm = term;
            queuedDoNotAddState = doNotAddState;
            initIndex();
        }
    }

    function searchDone() {
        form.removeAttribute("data-running");

        // A magic trick to make search field loses focus on mobile,
        // which prevents the virtual keyboard from popping up.
        const header = document.querySelector('.header');
        if (header && header.classList.contains('fade')) {
            input.blur();
        }

        queuedTerm = null;
        queuedDoNotAddState = false;
    }

    function initIndex() {
        let request = new XMLHttpRequest();
        request.open("GET", "{{ partial "utils/relative-url.html" (dict "$" . "filename" (((.Site.GetPage "").OutputFormats.Get "SearchIndex").RelPermalink | strings.TrimPrefix "/")) }}");
        request.responseType = "json";
        request.addEventListener("load", function(event) {
            let documents = request.response;
            if (!documents)
            {
                console.error("Search index could not be downloaded, was it generated?");
                searchDone();
                return;
            }

            lookup = {};
            index = lunr(function() {
                const language = "{{ .Site.Language.Lang }}";
                if (language != "en" && lunr.hasOwnProperty(language)) {
                    this.use(lunr[language]);
                }

                // Use CJK-aware tokenizer; default trimmer strips Chinese bigrams.
                this.pipeline.remove(lunr.trimmer);
                this.tokenizer = tokenizeChinese;

                this.ref("uri");
                this.field("title");
                this.field("subtitle");
                this.field("content");
                this.field("description");
                this.field("categories");
                this.field("tags");

                for (let document of documents) {
                    this.add(document);
                    lookup[document.uri] = document;
                }
            });

            search(queuedTerm, queuedDoNotAddState);
        }, false);
        request.addEventListener("error", searchDone, false);
        request.send(null);
    }

    function search(term, doNotAddState) {
        try {
            let results = index.search(expandQuery(term));

            // Fallback to prefix matching only when an exact ASCII word has no hits.
            const cleanTerm = term.trim().toLowerCase();
            if (results.length === 0 && /^[a-z0-9]{3,}$/.test(cleanTerm)) {
                results = index.search(cleanTerm + "*");
            }

            let target = document.querySelector(".main-inner") || document.querySelector("main.home");
            let replaced = [];
            while (target.firstChild) {
                replaced.push(target.firstChild);
                target.removeChild(target.firstChild);
            }
            if (!origContent) {
                origContent = replaced;
            }

            let title = document.createElement("h1");
            title.id = "search-results";
            title.className = "list-title";

            // This is an overly simple pluralization scheme, it will only work
            // for some languages.
            if (results.length == 0) {
                title.textContent = "{{ i18n "searchResultsNone" (dict "Term" "{}") }}".replace("{}", term);
            }
            else if (results.length == 1) {
                title.textContent = "{{ i18n "searchResultsTitle" (dict "Count" 1 "Term" "{}") }}".replace("{}", term);
            }
            else {
                title.textContent = "{{ i18n "searchResultsTitle" (dict "Count" 13579 "Term" "{}") }}".replace("{}", term).replace("13579", results.length);
            }
            target.appendChild(title);
            document.title = title.textContent;

            let template = document.getElementById("search-result");
            for (let result of results) {
                let doc = lookup[result.ref];

                let element = template.content.cloneNode(true);
                element.querySelector(".summary-title-link").href = element.querySelector(".read-more-link").href = doc.uri;
                element.querySelector(".summary-title-link").textContent = doc.title;
                element.querySelector(".summary").textContent = truncateToEndOfSentence(doc.content, 70);
                target.appendChild(element);
            }
            title.scrollIntoView(true);

            if (!doNotAddState) {
                history.pushState({type: "search", term: term}, title.textContent, "#search=" + encodeURIComponent(term));
            }

            {{ if .Site.Params.enableNavToggle }}
                let navToggleLabel = document.querySelector('.nav-toggle');
                if (navToggleLabel && navToggleLabel.classList.contains("open")) {
                    document.getElementById(navToggleLabel.getAttribute("for")).click();
                }
            {{ end }}
        }
        finally {
            searchDone();
        }
    }

    // This matches Hugo's own summary logic:
    // https://github.com/gohugoio/hugo/blob/b5f39d23b86f9cb83c51da9fe4abb4c19c01c3b7/helpers/content.go#L543
    function truncateToEndOfSentence(text, minWords)
    {
        let match;
        let result = "";
        let wordCount = 0;
        let regexp = /(\S+)(\s*)/g;
        while (match = regexp.exec(text)) {
            wordCount++;
            if (wordCount <= minWords) {
                result += match[0];
            }
            else
            {
                let char1 = match[1][match[1].length - 1];
                let char2 = match[2][0];
                if (/[.?!"]/.test(char1) || char2 == "\n") {
                    result += match[1];
                    break;
                }
                else {
                    result += match[0];
                }
            }
        }
        return result;
    }
}, {once: true});
