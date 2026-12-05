"""Turn a user-typed search string into safe FTS5 MATCH expressions.

Raw user input must never reach MATCH directly: characters like `-`, `"`, `:`,
`(` or a bare `AND` are FTS5 syntax and raise errors. Every term is therefore
emitted as a double-quoted FTS5 string, and only the small syntax below is
interpreted:

    word            must appear (terms are ANDed; the porter stemmer means
                    "learning" also matches "learn", "learned", …)
    "exact phrase"  words must appear together, in order
    -word / -"a b"  exclude videos that mention it
    word*           prefix match ("neuro*" → neuron, neuroscience, …)
    a OR b          either term
"""
import re
from dataclasses import dataclass, field

_TOKEN_RE = re.compile(r'(-?)"([^"]*)"?(\*?)|(\S+)')
_WORD_CHAR = re.compile(r"\w")


@dataclass
class ParsedQuery:
    match: str | None = None          # FTS5 expression for what must match
    exclude: str | None = None        # FTS5 expression for what must NOT match
    terms: list[str] = field(default_factory=list)  # plain terms, for client-side highlighting


def _quote(text: str, prefix: bool) -> str:
    return '"' + text.replace('"', '""') + '"' + ("*" if prefix else "")


def parse(raw: str) -> ParsedQuery:
    # OR-groups ANDed together. FTS5 gives AND higher precedence than OR, but
    # people mean `python OR rust tutorial` as (python OR rust) AND tutorial.
    groups: list[list[str]] = []
    negatives: list[str] = []
    terms: list[str] = []
    pending_or = False

    for m in _TOKEN_RE.finditer(raw or ""):
        neg, phrase, phrase_star, word = m.groups()
        if word is not None:
            if word == "OR":
                pending_or = bool(groups)
                continue
            neg = "-" if word.startswith("-") and len(word) > 1 else ""
            if neg:
                word = word[1:]
            prefix = word.endswith("*")
            text = word.rstrip("*")
        else:
            prefix = bool(phrase_star)
            text = phrase.strip()

        if not _WORD_CHAR.search(text):
            continue  # pure punctuation tokenizes to nothing → would be an FTS error
        expr = _quote(text, prefix)
        if neg:
            negatives.append(expr)
            continue
        if pending_or:
            groups[-1].append(expr)
        else:
            groups.append([expr])
        terms.append(text)
        pending_or = False

    match = " AND ".join(g[0] if len(g) == 1 else "(" + " OR ".join(g) + ")" for g in groups)
    return ParsedQuery(
        match=match or None,
        # FTS5 can't express a pure negation, so exclusions are applied as a
        # separate "video mentions any of these" filter.
        exclude=" OR ".join(negatives) or None,
        terms=terms,
    )
