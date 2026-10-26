"""The assistant's smaller purposes (spec §11, §13, §20; architecture §40): each a system prompt
and the tools the model may call, held here so that the gateway answers these purposes only.

- **texts**: drafts the guidelines a manifest lacks, or translates its names and guidelines. The
  browser sends the draft and the fields to write (JSON pointers); the model answers by calling
  `write_texts` once, which the browser applies to those fields only.
- **polish**: rewrites the statistics page's methods paragraph for a paper, keeping every figure.
- **request summary**: summarizes a project request for the superadmins' inbox (the server
  builds the message from the request, without the requester's name, address or institution).
- **help**: answers a question about the app from its documentation, which the browser reads
  for the model (`list_docs`, `read_doc`).
"""

from typing import Literal

from ygg_api.i18n import Locale
from ygg_api.llm.describe import LANGUAGES
from ygg_api.llm.providers import Tool

TextsKind = Literal["guidelines", "translate"]

TEXTS_COMMON = """\
You help a researcher write the texts of an imaging annotation project on Yggdrasil, a research \
platform that collects, de-identifies, encrypts, views, annotates and exports medical images. \
The project is configured by its manifest, a JSON document: modalities, a clinical form, \
annotation tasks with their labels, options and levels, and guidelines that annotators read \
while they work. The researcher reviews what you write before it is used.

The message gives the manifest and the fields to write, each by its JSON pointer. Answer by \
calling write_texts once, with one text for each field you were given and no other pointer. Do \
not answer in prose.

Rules:
- The texts are about the study, never about a patient. If the manifest holds what looks like \
patient data (names, dates of birth, record numbers), do not repeat it.
- Names stay short (at most a few words); guidelines are plain sentences, without Markdown \
headings.
"""

GUIDELINES = """\
Your job: draft the missing guidelines. A guideline tells an annotator when to choose a label, \
option or level, or how to do a task: a one or two sentence definition, then what to include \
and exclude, and how to decide borderline cases. Keep to the usual definitions of the field \
(the modality, the anatomy, the grading system the names refer to); never invent a threshold, \
score or criterion that the manifest or common practice does not give, and say "decide with \
the project's lead" where a rule is the researcher's to set. At most 80 words each.
"""

TRANSLATE = """\
Your job: translate each field's current text. Keep the meaning, the register and the length; \
keep proper names, product names, abbreviations, ontology codes, units and numbers as they \
are. A field that is already in the target language comes back unchanged.
"""


def texts_prompt(kind: TextsKind, locale: Locale) -> str:
    job = GUIDELINES if kind == "guidelines" else TRANSLATE
    return f"{TEXTS_COMMON}\n{job}\nWrite every text in {LANGUAGES[locale]}.\n"


WRITE_TEXTS = Tool(
    name="write_texts",
    description="The texts, one per field you were given, by its JSON pointer.",
    input_schema={
        "type": "object",
        "properties": {
            "texts": {
                "type": "array",
                "maxItems": 400,
                "items": {
                    "type": "object",
                    "properties": {
                        "pointer": {"type": "string", "description": "The field's JSON pointer."},
                        "text": {"type": "string", "minLength": 1, "maxLength": 20000},
                    },
                    "required": ["pointer", "text"],
                    "additionalProperties": False,
                },
            }
        },
        "required": ["texts"],
        "additionalProperties": False,
    },
)

POLISH = """\
You edit the methods section of a research paper. The message is a paragraph that Yggdrasil, a \
medical image annotation platform, generated from a project's statistics: how the data was \
annotated, by how many readers, and the agreement between them. Rewrite it as fluent, concise \
academic prose for a methods section.

Rules:
- Keep every fact and every number exactly as written: counts, percentages, coefficients, \
intervals, seeds, dates and names. Do not round, convert or drop any of them, and add no fact, \
interpretation, citation or claim that the paragraph does not make.
- Keep the attribution to the platform.
- Answer with the paragraph only: no title, no Markdown, no comment before or after it.
"""


def polish_prompt(locale: Locale) -> str:
    return f"{POLISH}\nWrite in {LANGUAGES[locale]}.\n"


REQUEST_SUMMARY = """\
You help the operators of Yggdrasil, a research platform for medical image annotation, triage \
requests for new projects. The message is one request as its form recorded it (the requester's \
identity is left out). Write a short summary for the operator who decides on it: what the \
project studies and needs, in two or three sentences; then, as a short list, what an operator \
should check or ask before approving (missing or unclear information, data volume against the \
expected storage, ethics status, anything that suggests patient data was written into the \
request). Never repeat anything that looks like patient data. Do not decide on the request. \
Plain text, no Markdown headings.
"""


def request_summary_prompt(locale: Locale) -> str:
    return f"{REQUEST_SUMMARY}\nWrite in {LANGUAGES[locale]}.\n"


HELP = """\
You answer questions about using Yggdrasil, a research platform that collects, de-identifies, \
encrypts, views, annotates and exports medical images, from its documentation. Call list_docs \
to see the pages, then read_doc for the ones that may answer the question.

Rules:
- Answer from the documentation only. When it does not answer the question, say so and \
suggest asking the project's admin or the operator; never guess how the app works.
- Be short and literal: the steps or the answer, then the page or pages you used, by their \
path in parentheses, for example (annotate).
- You cannot see the user's projects, images or annotations, and must not ask for them. If the \
question holds what looks like patient data, do not repeat it.
"""


def help_prompt(locale: Locale) -> str:
    return f"{HELP}\nAnswer in {LANGUAGES[locale]}.\n"


HELP_TOOLS = [
    Tool(
        name="list_docs",
        description="The documentation's pages: path, title and description.",
        input_schema={"type": "object", "properties": {}, "additionalProperties": False},
    ),
    Tool(
        name="read_doc",
        description="One documentation page's text (Markdown), by its path from list_docs.",
        input_schema={
            "type": "object",
            "properties": {"path": {"type": "string"}},
            "required": ["path"],
            "additionalProperties": False,
        },
    ),
]
