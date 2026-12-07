"""Inter-reader agreement measures of the statistics report (``statistics-report``,
``specs/export/native-v1.md`` §11.9). Each returns None when the measure is undefined for its
data (too few items, or no variation to agree beyond chance on), never a misleading number.

They are the definitions the web app's statistics page used until 1.68.0 (``metrics.ts``),
checked against the same published values (``tests/test_export_statistics.py``):

- Cohen's kappa: Cohen, Educ. Psychol. Meas. 20 (1960).
- Fleiss' kappa: Fleiss, Psychol. Bull. 76 (1971); items with differing reader counts use each
  item's own count in its agreement (with equal counts this is Fleiss' formula).
- Krippendorff's alpha: Krippendorff, "Computing Krippendorff's alpha-reliability" (2011), with
  missing values; nominal, ordinal and interval differences.
- ICC: Shrout and Fleiss, Psychol. Bull. 86 (1979), ICC(1,1), ICC(2,1) and ICC(3,1); the one-way
  ICC(1,1) of items with differing reader counts uses the average group size k0.
- Dice and IoU (Jaccard) of two sets of pixels or voxels.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Hashable, Sequence
from dataclasses import dataclass
from typing import Literal

__all__ = [
    "Icc",
    "Overlap",
    "cohen_kappa",
    "dice",
    "fleiss_kappa",
    "icc",
    "icc_one_way",
    "iou",
    "krippendorff_alpha",
    "mean_of",
]

Rating = Hashable


def cohen_kappa(a: Sequence[Rating], b: Sequence[Rating]) -> float | None:
    """Cohen's kappa of two readers' categories on the same items (``a[i]`` and ``b[i]`` rate
    item i). None for fewer than two items, or when chance agreement is total."""
    if len(a) != len(b):
        raise ValueError("the readers rate different item counts")
    n = len(a)
    if n < 2:
        return None
    agreed = sum(1 for x, y in zip(a, b, strict=True) if x == y)
    left, right = Counter(a), Counter(b)
    observed = agreed / n
    chance = sum((count / n) * (right.get(category, 0) / n) for category, count in left.items())
    if chance >= 1:
        return None
    return (observed - chance) / (1 - chance)


def fleiss_kappa(items: Sequence[Sequence[Rating]]) -> float | None:
    """Fleiss' kappa of items each rated by at least two readers (``items[i]``: the categories
    item i was given, one per reader). Items rated once are left out. None for fewer than two
    items or a single category throughout."""
    rated = [ratings for ratings in items if len(ratings) >= 2]
    if len(rated) < 2:
        return None
    totals: Counter[Rating] = Counter()
    ratings = 0
    agreement = 0.0
    for item in rated:
        counts = Counter(item)
        n = len(item)
        pairs = sum(count * (count - 1) for count in counts.values())
        totals.update(counts)
        agreement += pairs / (n * (n - 1))
        ratings += n
    observed = agreement / len(rated)
    chance = sum((count / ratings) ** 2 for count in totals.values())
    if chance >= 1:
        return None
    return (observed - chance) / (1 - chance)


def krippendorff_alpha(
    units: Sequence[Sequence[Rating]],
    level: Literal["nominal", "ordinal", "interval"],
    order: Sequence[str] | None = None,
) -> float | None:
    """Krippendorff's alpha of ``units`` (each: the values the readers gave it; missing readings
    are simply absent). Units with fewer than two values are left out. ``order`` ranks the
    categories of an ordinal scale (values not in it are left out). None with fewer than two
    pairable values or no expected disagreement."""
    pairable = [
        [v for v in values if level != "ordinal" or order is None or str(v) in order]
        for values in units
    ]
    pairable = [values for values in pairable if len(values) >= 2]
    n = sum(len(values) for values in pairable)
    if n < 2:
        return None
    if level == "interval":
        return _interval_alpha([[float(v) for v in values] for values in pairable], n)  # type: ignore[arg-type]
    categories = (
        list(order)
        if level == "ordinal" and order
        else sorted({str(v) for u in pairable for v in u})
    )
    index = {category: i for i, category in enumerate(categories)}
    size = len(categories)
    coincidence = [[0.0] * size for _ in range(size)]
    for values in pairable:
        m = len(values)
        counts = [0.0] * size
        for value in values:
            counts[index[str(value)]] += 1
        for c in range(size):
            if counts[c] == 0:
                continue
            for k in range(size):
                pairs = counts[c] * (counts[c] - 1) if c == k else counts[c] * counts[k]
                if pairs > 0:
                    coincidence[c][k] += pairs / (m - 1)
    marginal = [sum(row) for row in coincidence]

    def delta(c: int, k: int) -> float:
        if c == k:
            return 0.0
        if level == "nominal":
            return 1.0
        low, high = (c, k) if c < k else (k, c)
        total = sum(marginal[low : high + 1]) - (marginal[low] + marginal[high]) / 2
        return total * total

    observed = 0.0
    expected = 0.0
    for c in range(size):
        for k in range(size):
            if c == k:
                continue
            d = delta(c, k)
            observed += coincidence[c][k] * d
            expected += marginal[c] * marginal[k] * d
    if expected == 0:
        return None
    return 1 - ((n - 1) * observed) / expected


def _interval_alpha(units: Sequence[Sequence[float]], n: int) -> float | None:
    within = 0.0
    total = 0.0
    squares = 0.0
    for values in units:
        m = len(values)
        unit_sum = sum(values)
        unit_squares = sum(v * v for v in values)
        within += 2 * (m * unit_squares - unit_sum * unit_sum) / (m - 1)
        total += unit_sum
        squares += unit_squares
    observed = within / n
    expected = 2 * (n * squares - total * total) / (n * (n - 1))
    if expected <= 0:
        return None
    return 1 - observed / expected


@dataclass(frozen=True)
class Icc:
    icc1: float
    """One-way random effects, single rater: ICC(1,1)."""
    icc2: float
    """Two-way random effects, absolute agreement, single rater: ICC(2,1)."""
    icc3: float
    """Two-way mixed effects, consistency, single rater: ICC(3,1)."""


def icc(rows: Sequence[Sequence[float]]) -> Icc | None:
    """The intraclass correlations of a complete table: ``rows[i][j]`` is reader j's number for
    item i. None for fewer than two items or readers, or no variance."""
    n = len(rows)
    k = len(rows[0]) if rows else 0
    if n < 2 or k < 2:
        return None
    if any(len(row) != k for row in rows):
        raise ValueError("the table is not complete")
    grand = sum(sum(row) for row in rows) / (n * k)
    ss_rows = sum(k * (sum(row) / k - grand) ** 2 for row in rows)
    ss_total = sum((value - grand) ** 2 for row in rows for value in row)
    columns = [sum(row[j] for row in rows) for j in range(k)]
    ss_columns = sum(n * (total / n - grand) ** 2 for total in columns)
    ms_rows = ss_rows / (n - 1)
    ms_columns = ss_columns / (k - 1)
    ms_error = (ss_total - ss_rows - ss_columns) / ((n - 1) * (k - 1))
    ms_within = (ss_total - ss_rows) / (n * (k - 1))
    den1 = ms_rows + (k - 1) * ms_within
    den2 = ms_rows + (k - 1) * ms_error + k * (ms_columns - ms_error) / n
    den3 = ms_rows + (k - 1) * ms_error
    if den1 == 0 or den2 == 0 or den3 == 0:
        return None
    return Icc(
        (ms_rows - ms_within) / den1, (ms_rows - ms_error) / den2, (ms_rows - ms_error) / den3
    )


def icc_one_way(items: Sequence[Sequence[float]]) -> float | None:
    """The one-way ICC(1,1) of items rated by differing numbers of readers (items rated once are
    left out), with the average group size k0. None for fewer than two items or no variance."""
    groups = [values for values in items if len(values) >= 2]
    a = len(groups)
    if a < 2:
        return None
    count = sum(len(values) for values in groups)
    sizes = sum(len(values) ** 2 for values in groups)
    grand = sum(sum(values) for values in groups) / count
    between = 0.0
    within = 0.0
    for values in groups:
        mean = sum(values) / len(values)
        between += len(values) * (mean - grand) ** 2
        within += sum((value - mean) ** 2 for value in values)
    ms_between = between / (a - 1)
    ms_within = within / (count - a)
    k0 = (count - sizes / count) / (a - 1)
    den = ms_between + (k0 - 1) * ms_within
    if den == 0:
        return None
    return (ms_between - ms_within) / den


@dataclass(frozen=True)
class Overlap:
    """The sizes of two regions and of their intersection (pixels, voxels or areas)."""

    a: float
    b: float
    both: float


def dice(overlap: Overlap) -> float | None:
    """2|A and B| / (|A| + |B|); None when both are empty."""
    total = overlap.a + overlap.b
    return None if total == 0 else 2 * overlap.both / total


def iou(overlap: Overlap) -> float | None:
    """|A and B| / |A or B|; None when both are empty."""
    union = overlap.a + overlap.b - overlap.both
    return None if union == 0 else overlap.both / union


def mean_of(values: Sequence[float | None]) -> float | None:
    """The mean of the defined values; None when none is."""
    defined = [value for value in values if value is not None]
    return None if not defined else sum(defined) / len(defined)
