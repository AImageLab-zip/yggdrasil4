"""The languages of the interface and of emails (WP-80).

An account chooses its language (``users.locale``, plaintext per spec §4); until it does, the web
app follows the browser and the server writes emails in the language of the request that caused
them, or the installation's default (``YGG_DEFAULT_LOCALE``). Each email module keeps its texts
in a ``catalog``: one template per locale and key, with ``str.format`` fields. ``test_i18n.py``
fails when a catalog lacks a locale or a key, or when a translation's fields differ.
"""

import string
from datetime import date, datetime
from typing import Literal, get_args

Locale = Literal["en", "it"]
LOCALES: tuple[Locale, ...] = get_args(Locale)
DEFAULT_LOCALE: Locale = "en"

Catalog = dict[Locale, dict[str, str]]
CATALOGS: dict[str, Catalog] = {}
"""Every email catalog, by name, for the completeness test."""


def catalog(name: str, texts: Catalog) -> Catalog:
    """Register an email module's texts."""
    CATALOGS[name] = texts
    return texts


def pick(*candidates: str | None) -> Locale:
    """The first supported locale among ``candidates`` (an account's, a request's, the
    installation's), else English."""
    for candidate in candidates:
        if candidate in LOCALES:
            return candidate
    return DEFAULT_LOCALE


def fields(template: str) -> set[str]:
    """The ``str.format`` fields a template uses."""
    return {name for _, name, _, _ in string.Formatter().parse(template) if name}


_MONTHS: dict[Locale, tuple[str, ...]] = {
    "en": (
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ),
    "it": (
        "gennaio",
        "febbraio",
        "marzo",
        "aprile",
        "maggio",
        "giugno",
        "luglio",
        "agosto",
        "settembre",
        "ottobre",
        "novembre",
        "dicembre",
    ),
}


def format_date(day: date, locale: Locale) -> str:
    """``14 October 2026`` / ``14 ottobre 2026``: no system locale needed."""
    return f"{day.day} {_MONTHS[locale][day.month - 1]} {day.year}"


def format_datetime(moment: datetime, locale: Locale) -> str:
    """A UTC time with its date: ``14 October 2026 at 09:30 UTC`` / ``… alle 09:30 UTC``."""
    joint = "alle" if locale == "it" else "at"
    return f"{format_date(moment.date(), locale)} {joint} {moment:%H:%M} UTC"
