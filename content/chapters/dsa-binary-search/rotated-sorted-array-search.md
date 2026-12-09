---
title: Binary Search on Rotated Arrays
slug: rotated-sorted-array-search
category: dsa-binary-search
order: 2
must: true
xp: 20
summary: Apply binary search to a sorted array rotated at an unknown pivot by deciding at each step which half is still sorted.
readingMinutes: 12
exercises: []
---

## TL;DR

- A **rotated sorted array** is a sorted array whose tail was moved to the front: `[0,1,2,4,5,6,7]` rotated becomes `[4,5,6,7,0,1,2]`. It is not globally sorted, but it is two sorted runs glued together.
- At every step, **at least one half around `mid` is sorted**. Find which one, check if the target lies inside it, and keep or discard that half.
- To find the **minimum** (the pivot), compare `nums[mid]` with `nums[hi]`: if `nums[mid] > nums[hi]` the minimum is to the right, otherwise it is at `mid` or to the left.
- Still O(log n). With duplicates the worst case degrades to O(n).

## Intuition

Think of a wrapped-around running track: the numbers rise, drop once at the pivot, then rise again. Cut anywhere and one side of the cut does not contain the drop, so it is a plain sorted range, where the usual "is the target between the ends?" test works. The other side may contain the drop and you cannot say anything about it directly, but if the target is not in the sorted side, it must be there.

## How it works

`nums = [4, 5, 6, 7, 0, 1, 2]`, target `0`:

```text
lo=0 hi=6 mid=3 (7). Left half [4..7] sorted (nums[lo]=4 <= 7). Is 4 <= 0 < 7? no -> lo = 4
lo=4 hi=6 mid=5 (1). Left half [0..1] sorted (0 <= 1). Is 0 <= 0 < 1? yes -> hi = 4
lo=4 hi=4 mid=4 (0) found
```

```mermaid
flowchart TD
  A["mid = middle of lo..hi"] --> B{"nums[mid] == target?"}
  B -- yes --> R["Return mid"]
  B -- no --> C{"nums[lo] <= nums[mid]?"}
  C -- "yes: left sorted" --> D{"nums[lo] <= target < nums[mid]?"}
  D -- yes --> E["hi = mid - 1"]
  D -- no --> F["lo = mid + 1"]
  C -- "no: right sorted" --> G{"nums[mid] < target <= nums[hi]?"}
  G -- yes --> F
  G -- no --> E
```

*Figure: decide which half is sorted, test whether the target belongs to it, then keep or discard it.*

### Finding the minimum

Find Minimum in Rotated Sorted Array: the minimum is the pivot, the only place where the order drops.

- If `nums[mid] > nums[hi]`, the drop is in `(mid, hi]`: `lo = mid + 1`.
- Otherwise the right part is sorted and the minimum is `mid` or to its left: `hi = mid`.
- Stop when `lo === hi`.

Comparing with `nums[hi]` (not `nums[lo]`) is the trick: it also handles the unrotated case where the array is already sorted.

## Template

```js
// Search a target in a rotated array of distinct values
function searchRotated(nums, target) {
  let lo = 0, hi = nums.length - 1;
  while (lo <= hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (nums[mid] === target) return mid;
    if (nums[lo] <= nums[mid]) {                    // left half sorted
      if (nums[lo] <= target && target < nums[mid]) hi = mid - 1;
      else lo = mid + 1;
    } else {                                        // right half sorted
      if (nums[mid] < target && target <= nums[hi]) lo = mid + 1;
      else hi = mid - 1;
    }
  }
  return -1;
}

// Minimum of a rotated array of distinct values
function findMin(nums) {
  let lo = 0, hi = nums.length - 1;
  while (lo < hi) {
    const mid = lo + ((hi - lo) >> 1);
    if (nums[mid] > nums[hi]) lo = mid + 1;
    else hi = mid;
  }
  return nums[lo];
}
```

## Complexity

- **Time**: O(log n) with distinct values; each step halves the range.
- **Space**: O(1).
- With **duplicates**, `nums[lo] === nums[mid] === nums[hi]` hides which side is sorted; you shrink by one (`hi--` or `lo++`) and the worst case, e.g. all equal, is O(n).

## Recognizing the pattern

Signals:

- "Sorted array **rotated** at some pivot", "O(log n) required".
- "Find the minimum/pivot in a rotated array."
- A sorted structure that has been cyclically shifted.

Look-alikes:

- Plain sorted array: [classic binary search](/chapters/binary-search-classic).
- Unsorted array with no structure: no O(log n) approach; scan or hash.
- Two-step solution: find the pivot first, then binary search in the correct side. Valid, but the one-pass version above is shorter.

## Common pitfalls

- Using `nums[lo] < nums[mid]` instead of `<=`: when `lo === mid` (two elements left), the left half is a single sorted element.
- Making the range comparison on the wrong side (`target <= nums[mid]` vs `<`): `mid` is already checked, keep it strict.
- Comparing with `nums[lo]` for the min search fails on non-rotated arrays; compare with `nums[hi]`.
- Single-element array, two elements, and an array rotated by `0` or `n` positions.
- Duplicates: mention they break the "one half is sorted" test for equal ends.
- Target absent: return `-1`, do not return `lo` by accident.

## Interview talking points

- "It is not sorted, but binary search only needs me to eliminate half each step. One half is always sorted."
- Walk the decision: which half is sorted? Is the target inside that sorted range? Keep or discard.
- Explain why the min search compares with `hi` and why the loop ends with `lo === hi`.
- Call out the duplicate caveat and the O(n) worst case without being asked.
- Brute force: linear scan O(n); improved: O(log n) with the same O(1) space.
- Test cases: no rotation, rotation by one, target at pivot, target missing, length 1 and 2.

## Further reading

- [Binary Search: The Classic](/chapters/binary-search-classic).
- [Binary Search on the Answer](/chapters/binary-search-on-answer), the next topic.
- [Arrays & Strings Essentials](/chapters/arrays-and-strings).
