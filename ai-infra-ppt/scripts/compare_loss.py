#!/usr/bin/env python3
"""Check paired loss measurements. Emit JSON without modifying the input."""
import argparse
import csv
import json
import math
from decimal import Decimal, InvalidOperation
from pathlib import Path
from statistics import mean


def number(value):
    # Relative errors can overflow a binary float even when both inputs fit.
    result = float(value)
    if not math.isfinite(result) or (value != 0 and result == 0):
        raise ValueError("数值超出图表范围")
    return result


def compare(stream):
    reader = csv.DictReader(stream, strict=True)
    if sorted(reader.fieldnames or []) != ["gpu", "npu", "step"]:
        raise ValueError("表头应为 step,gpu,npu，每列只出现一次")
    pairs = {}
    for row in reader:
        if None in row or any(not (s or "").strip() for s in row.values()):
            raise ValueError(f"第 {reader.line_num} 行有缺失值或多余列")
        try:
            step = int(row["step"])
            gpu, npu = Decimal(row["gpu"]), Decimal(row["npu"])
        except (InvalidOperation, ValueError) as exc:
            raise ValueError(f"第 {reader.line_num} 行格式错误") from exc
        if step < 0 or not gpu.is_finite() or not npu.is_finite():
            raise ValueError(f"第 {reader.line_num} 行步数或 loss 无效")
        if step in pairs:
            raise ValueError(f"训练步数重复，step={step}")
        number(gpu)
        number(npu)
        pairs[step] = (gpu, npu)
    if not pairs:
        raise ValueError("没有可比较的数据")

    points, errors, excluded = [], [], []
    for step, (gpu, npu) in sorted(pairs.items()):
        gap = npu - gpu
        if gpu == 0:
            error = None
            excluded.append(step)
        else:
            error = abs(gap / gpu) * 1000
            errors.append(error)
        points.append({
            "step": step, "gpu": number(gpu), "npu": number(npu),
            "npu_minus_gpu": number(gap),
            "abs_relative_per_mille": None if error is None else number(error),
        })
    return {
        "points": points,
        "npu_lower": sum(n < g for g, n in pairs.values()),
        "gpu_lower": sum(g < n for g, n in pairs.values()),
        "ties": sum(g == n for g, n in pairs.values()),
        "relative_count": len(errors),
        "excluded_zero_gpu_steps": excluded,
        "mean_abs_relative_per_mille": number(mean(errors)) if errors else None,
        "max_abs_relative_per_mille": number(max(errors)) if errors else None,
    }


def main():
    parser = argparse.ArgumentParser(description="核对逐步 loss 差值和相对误差（‰）")
    parser.add_argument("csv_file", type=Path, help="UTF-8 CSV，表头 step,gpu,npu")
    args = parser.parse_args()
    try:
        with args.csv_file.open(encoding="utf-8-sig", newline="") as stream:
            result = compare(stream)
        print(json.dumps(result, ensure_ascii=False, indent=2, allow_nan=False))
    except (OSError, ValueError, ArithmeticError, csv.Error) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
