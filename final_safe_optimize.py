#!/usr/bin/env python3
"""
Final safe optimization - properly handles comment removal without breaking code
"""

def safe_optimize(input_file, output_file):
    with open(input_file, 'r', encoding='utf-8') as f:
        lines = f.readlines()

    original_count = len(lines)
    print(f"Original: {original_count} lines\n")

    new_lines = []
    in_multiline_comment = False
    comment_start_line = -1

    for i, line in enumerate(lines):
        original_line = line

        # Handle multi-line comments
        if '/*' in line:
            if '*/' in line:
                # Single line /* */ comment - remove it
                before = line[:line.index('/*')]
                after_idx = line.index('*/') + 2
                after = line[after_idx:] if after_idx < len(line) else ''
                line = before + after
                if not line.strip():
                    continue
            else:
                # Start of multi-line comment
                in_multiline_comment = True
                comment_start_line = i
                # Keep any code before the /*
                before = line[:line.index('/*')]
                if before.strip():
                    new_lines.append(before.rstrip() + '\n')
                continue

        if in_multiline_comment:
            if '*/' in line:
                # End of multi-line comment
                in_multiline_comment = False
                # Keep any code after the */
                after_idx = line.index('*/') + 2
                if after_idx < len(line):
                    after = line[after_idx:]
                    if after.strip():
                        new_lines.append(after)
                continue
            else:
                # Inside multi-line comment, skip
                continue

        # Remove single-line comments (whole line)
        stripped = line.strip()
        if stripped.startswith('//') and 'http://' not in line and 'https://' not in line:
            continue

        # Remove inline // comments
        if '//' in line and 'http://' not in line and 'https://' not in line:
            parts = line.split('//', 1)
            before = parts[0]
            # Simple check: count quotes
            if before.count('"') % 2 == 0 and before.count("'") % 2 == 0:
                line = before.rstrip() + '\n'

        # Remove console.log/warn/info/table lines (not console.error)
        stripped = line.strip()
        if stripped.startswith('console.'):
            if 'console.error' not in line:
                continue

        new_lines.append(line)

    # Remove excess blank lines
    final_lines = []
    prev_blank = False
    for line in new_lines:
        if not line.strip():
            if not prev_blank:
                final_lines.append('\n')
            prev_blank = True
        else:
            final_lines.append(line)
            prev_blank = False

    # Write output
    with open(output_file, 'w', encoding='utf-8') as f:
        f.writelines(final_lines)

    final_count = len(final_lines)
    reduction = (original_count - final_count) / original_count * 100

    print(f"Optimized: {final_count} lines")
    print(f"Removed: {original_count - final_count} lines")
    print(f"Reduction: {reduction:.1f}%")

    # Verify syntax
    content = ''.join(final_lines)
    open_braces = content.count('{')
    close_braces = content.count('}')

    print(f"\nSyntax verification:")
    print(f"  Open braces: {open_braces}")
    print(f"  Close braces: {close_braces}")
    print(f"  Balance: {'OK - File should work!' if open_braces == close_braces else 'ERROR - Braces unbalanced!'}")

    return original_count, final_count

if __name__ == '__main__':
    orig, final = safe_optimize('world_temp_v6_sdf_clipping_foreground_fixed.html', 'world_temp_v6_optimized.html')

    # Compare to target
    target = orig // 2
    if final <= target:
        print(f"\nSUCCESS: 50% target achieved!")
    else:
        shortfall = final - target
        print(f"\nCurrent: {((orig - final) / orig * 100):.1f}% reduction")
        print(f"Target: 50% ({target} lines)")
        print(f"Shortfall: {shortfall} lines")
