"""Regression tests for defects named in the foundation audit.

- Strategic-demo pathfinding must never route through obstructed terrain
  when no valid path exists (it must fail cleanly with []).
- Tactical-demo line of sight must use real environmental obstruction,
  not a distance/angle approximation.
- Raycaster DDA must be correct in all four quadrants (negative direction
  components included).
"""
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from trigame_ascendant.agents import astar, line_of_sight
from trigame_ascendant.mathcore import Vec2
from trigame_ascendant.renderer import cast_ray


class TestAstarFailsCleanly(unittest.TestCase):
    def test_enclosed_goal_returns_no_path(self):
        grid = [".....",
                ".###.",
                ".#.#.",
                ".###.",
                "....."]
        self.assertEqual(astar(grid, (0, 0), (2, 2)), [])

    def test_wall_separating_start_and_goal(self):
        grid = ["..#..",
                "..#..",
                "..#.."]
        self.assertEqual(astar(grid, (0, 1), (4, 1)), [])

    def test_blocked_goal_and_start(self):
        grid = [".#.", "..."]
        self.assertEqual(astar(grid, (0, 0), (1, 0)), [])
        self.assertEqual(astar(grid, (1, 0), (0, 1)), [])
        self.assertEqual(astar(grid, (0, 0), (9, 9)), [])

    def test_path_never_crosses_walls(self):
        grid = [".....",
                ".###.",
                ".....",
                ".###.",
                "....."]
        path = astar(grid, (0, 0), (4, 4))
        self.assertTrue(path)
        for x, y in path:
            self.assertNotEqual(grid[y][x], "#")
        for (x1, y1), (x2, y2) in zip(path, path[1:]):
            self.assertEqual(abs(x2 - x1) + abs(y2 - y1), 1)

    def test_diagonal_never_cuts_corners(self):
        grid = [".#",
                "#."]
        self.assertEqual(astar(grid, (0, 0), (1, 1), allow_diagonal=True), [])


class TestLineOfSightObstruction(unittest.TestCase):
    GRID = [".....",
            "..#..",
            "..#..",
            "..#..",
            "....."]

    def test_wall_blocks(self):
        self.assertFalse(line_of_sight(self.GRID, (0.5, 2.5), (4.5, 2.5)))

    def test_clear_row_and_column(self):
        self.assertTrue(line_of_sight(self.GRID, (0.5, 0.5), (4.5, 0.5)))
        self.assertTrue(line_of_sight(self.GRID, (0.5, 0.5), (0.5, 4.5)))

    def test_diagonal_through_wall_corner_blocked(self):
        # Segment passes exactly through the corner of the wall column.
        self.assertFalse(line_of_sight(self.GRID, (1.5, 0.5), (3.5, 2.5)))

    def test_target_inside_wall_not_visible(self):
        self.assertFalse(line_of_sight(self.GRID, (0.5, 2.5), (2.5, 2.5)))


class TestDdaAllQuadrants(unittest.TestCase):
    GRID = ["#####",
            "#...#",
            "#...#",
            "#...#",
            "#####"]

    def test_cardinal_directions(self):
        center = Vec2(2.5, 2.5)
        for direction in (Vec2(1, 0), Vec2(-1, 0), Vec2(0, 1), Vec2(0, -1)):
            hit = cast_ray(self.GRID, center, direction)
            self.assertIsNotNone(hit)
            self.assertAlmostEqual(hit.distance, 1.5)

    def test_diagonal_directions(self):
        center = Vec2(2.5, 2.5)
        for angle in (math.pi / 4, 3 * math.pi / 4,
                      5 * math.pi / 4, 7 * math.pi / 4):
            hit = cast_ray(self.GRID, center,
                           Vec2(math.cos(angle), math.sin(angle)))
            self.assertIsNotNone(hit)
            self.assertAlmostEqual(hit.distance, 1.5 * math.sqrt(2), places=6)


if __name__ == "__main__":
    unittest.main()
