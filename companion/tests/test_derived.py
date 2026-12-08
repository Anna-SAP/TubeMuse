"""派生的替换音（"中文男声"）：清单本身、加法、排列。只用标准库，不需要 torch / 模型。"""

from __future__ import annotations

import math
import re
import unittest
from pathlib import Path

from tubemuse_voice import derived, models
from tubemuse_voice.derived import DERIVED, DerivedVoice

SHIPPED = [Path(f.path).stem for f in models.FILES if f.path.startswith("voices/")]
#: 扩展那边只认这种 id（src/core/voice-swap.ts 的 ID_RE），别的会被它丢掉
EXTENSION_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
#: 偏移量的指纹。重新算过偏移量（companion/tools/derive_voice.py）才改这里，并在 DECISIONS 里记下新的实测
ZH_MALE_FINGERPRINT = "49108848b8362e869c5b057017ab2544de09f529accc8b687e431147448853aa"


class TheList(unittest.TestCase):
    def test_there_is_a_chinese_male_voice_derived_from_the_shipped_chinese_voice(self):
        zh_male = next(d for d in DERIVED if d.id == "zh-male")
        self.assertEqual(zh_male.label, "中文男声")
        self.assertEqual(zh_male.base, "zh")

    def test_the_list_has_no_problems_against_the_shipped_voices(self):
        self.assertEqual(derived.problems(SHIPPED), [])

    def test_ids_are_ones_the_extension_accepts_and_labels_fit_its_limit(self):
        for d in DERIVED:
            self.assertRegex(d.id, EXTENSION_ID)
            self.assertTrue(d.label.strip())
            self.assertLessEqual(len(d.label), 40)

    def test_offsets_are_256_finite_numbers_of_a_plausible_size(self):
        # 自带音色的模在 10–12.3 之间。偏移量是"同一个音色降调前后的差"：太小等于没变，太大就跑到模型没见过的地方去了
        for d in DERIVED:
            self.assertEqual(len(d.offset), derived.TONE_DIM)
            self.assertTrue(all(math.isfinite(v) for v in d.offset))
            norm = math.sqrt(sum(v * v for v in d.offset))
            self.assertGreater(norm, 3.0)
            self.assertLess(norm, 15.0)

    def test_the_offset_is_the_one_that_was_measured(self):
        zh_male = next(d for d in DERIVED if d.id == "zh-male")
        self.assertEqual(derived.fingerprint(zh_male), ZH_MALE_FINGERPRINT)


class Problems(unittest.TestCase):
    def offset(self, n: int = derived.TONE_DIM) -> tuple[float, ...]:
        return tuple(0.5 for _ in range(n))

    def test_an_id_that_clashes_with_a_shipped_voice_is_reported(self):
        self.assertIn("重了", "".join(derived.problems(["zh"], [DerivedVoice("zh", "x", "zh", self.offset())])))

    def test_two_derived_voices_with_the_same_id_are_reported(self):
        twice = [DerivedVoice("a", "x", "zh", self.offset()), DerivedVoice("a", "y", "zh", self.offset())]
        self.assertIn("重了", "".join(derived.problems(["zh"], twice)))

    def test_a_base_that_is_not_shipped_is_reported(self):
        self.assertIn("不在自带音色里", "".join(derived.problems(["zh"], [DerivedVoice("a", "x", "nope", self.offset())])))

    def test_a_wrong_dimension_is_reported(self):
        self.assertIn("255 维", "".join(derived.problems(["zh"], [DerivedVoice("a", "x", "zh", self.offset(255))])))

    def test_a_value_that_is_not_a_number_is_reported(self):
        bad = (*self.offset(255), float("nan"))
        self.assertIn("不是数", "".join(derived.problems(["zh"], [DerivedVoice("a", "x", "zh", bad)])))


class Apply(unittest.TestCase):
    def test_the_derived_tone_is_the_base_plus_the_offset(self):
        d = DerivedVoice("a", "x", "zh", (0.5, -1.0, 0.25))
        self.assertEqual(derived.apply([1.0, 2.0, 3.0], d), [1.5, 1.0, 3.25])

    def test_a_dimension_mismatch_raises_and_does_not_truncate(self):
        d = DerivedVoice("a", "x", "zh", (0.5, -1.0, 0.25))
        with self.assertRaises(ValueError):
            derived.apply([1.0, 2.0], d)


class Order(unittest.TestCase):
    def test_shipped_voices_keep_their_order_and_each_derived_voice_follows_its_base(self):
        ids = [vid for vid, _ in derived.ordered(SHIPPED)]
        self.assertEqual([i for i in ids if i in SHIPPED], SHIPPED)
        self.assertEqual(ids[ids.index("zh") + 1], "zh-male")
        self.assertEqual(len(ids), len(SHIPPED) + len(DERIVED))
        # 第一个仍是自带的"中文"：扩展把列表里的第一个当默认替换音，默认值不因为多了一个音色而变
        self.assertEqual(ids[0], "zh")

    def test_the_second_item_says_which_voices_are_derived(self):
        marks = dict(derived.ordered(SHIPPED))
        self.assertIsNone(marks["zh"])
        self.assertEqual(marks["zh-male"].base, "zh")

    def test_a_derived_voice_whose_base_is_missing_is_left_out_of_the_order(self):
        # 引擎载入时 problems() 会先拦下这种情况；这里只确认排列函数不会凭空造一个出来
        orphan = [DerivedVoice("a", "x", "nope", (0.0,) * derived.TONE_DIM)]
        self.assertEqual([vid for vid, _ in derived.ordered(["zh"], orphan)], ["zh"])


if __name__ == "__main__":
    unittest.main()
