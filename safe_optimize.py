#!/usr/bin/env python3
"""
Safe optimization - only removes comments and console.log
Does NOT touch code structure to avoid breaking syntax
"""

import re

def safe_optimize(input_file, output_file):
    with open(input_file, 'r', encoding='utf-8') as f:
        lines = f.readlines()

    original_count = len(lines)
    print(f"Original: {original_count} lines\n")

    new_lines = []
    in_multiline_comment = False

    for i, line in enumerate(lines):
        # Track multi-line comments
        if '/*' in line and '*/' not in line:
            in_multiline_comment = True
            continue
        if in_multiline_comment:
            if '*/' in line:
                in_multiline_comment = False
            continue

        # Skip single-line comments (entire line is comment)
        stripped = line.strip()
        if stripped.startswith('//') and not 'http://' in line:
            continue

        # Remove console.log/warn/info/table lines
        if stripped.startswith('console.') and 'console.error' not in line:
            continue

        # Remove inline comments at end of line
        if '//' in line and not 'http://' in line:
            # Simple heuristic: remove // and everything after if not in string
            parts = line.split('//')
            if len(parts) > 1:
                # Count quotes before //
                before = parts[0]
                if before.count('"') % 2 == 0 and before.count("'") % 2 == 0:
                    line = before.rstrip() + '\n'

        new_lines.append(line)

    # Second pass: remove excess blank lines
    final_lines = []
    blank_count = 0
    for line in new_lines:
        if not line.strip():
            blank_count += 1
            if blank_count <= 2:  # Allow max 2 consecutive blanks
                final_lines.append(line)
        else:
            blank_count = 0
            final_lines.append(line)

    # Write output
    with open(output_file, 'w', encoding='utf-8') as f:
        f.writelines(final_lines)

    final_count = len(final_lines)
    reduction = (original_count - final_count) / original_count * 100

    print(f"After removing comments: {final_count} lines")
    print(f"Reduction: {reduction:.1f}%")
    print(f"\nSaved to: {output_file}")

    # Verify balance
    content = ''.join(final_lines)
    open_braces = content.count('{')
    close_braces = content.count('}')

    print(f"\nSyntax check:")
    print(f"  Braces: {open_braces} open, {close_braces} close")
    print(f"  Balance: {'OK' if open_braces == close_braces else 'UNBALANCED'}")

    return original_count, final_count

if __name__ == '__main__':
    safe_optimize('world_temp_v6_sdf_clipping_foreground_fixed.html', 'world_temp_v6_optimized.html')
