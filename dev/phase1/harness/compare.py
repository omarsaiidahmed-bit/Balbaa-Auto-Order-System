import sys, os
import openpyxl

# Ensure UTF-8 stdout on Windows (safe where reconfigure is unavailable).
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')

# Phase 1 comparison — same checks as Phase 0 compare.py, but parametrized:
#   python compare.py [generated.xlsx] [golden.xlsx]
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
GEN = sys.argv[1] if len(sys.argv) > 1 else os.path.join(_PROJECT_ROOT, 'dev', 'phase2', 'out', 'generated.xlsx')
GOLDEN = sys.argv[2] if len(sys.argv) > 2 else os.path.join(_PROJECT_ROOT, 'test_data', 'golden_output', 'نواقص سيدي بشر 22.11.2026 (1).xlsx')


def norm(v):
    if v is None:
        return ''
    if isinstance(v, str):
        return v.strip()
    if isinstance(v, float) and v.is_integer():
        return int(v)
    return v


def cell_map(ws):
    m = {}
    for row in ws.iter_rows():
        for c in row:
            m[(c.row, c.column)] = norm(c.value)
    return m


def header_sig(ws):
    return [norm(ws.cell(row=2, column=c).value) for c in range(1, ws.max_column + 1)]


def main():
    if not os.path.exists(GEN):
        print('GENERATED NOT FOUND:', GEN)
        sys.exit(2)
    g = openpyxl.load_workbook(GOLDEN)
    n = openpyxl.load_workbook(GEN)
    fails = []

    if g.sheetnames != n.sheetnames:
        fails.append(f'sheet names/order: golden={g.sheetnames} gen={n.sheetnames}')
    else:
        print('OK  sheet names/order :', g.sheetnames)

    for name in g.sheetnames:
        if name not in n.sheetnames:
            continue
        gw, nw = g[name], n[name]
        tag = f'[{name}]'
        if (gw.max_row, gw.max_column) != (nw.max_row, nw.max_column):
            fails.append(f'{tag} dims: golden={gw.max_row}x{gw.max_column} gen={nw.max_row}x{nw.max_column}')
        else:
            print(f'OK  {tag} dims {gw.max_row}x{gw.max_column}')
        if header_sig(gw) != header_sig(nw):
            fails.append(f'{tag} header row2 mismatch')
        else:
            print(f'OK  {tag} header row2')
        if norm(gw.cell(row=1, column=3).value) != norm(nw.cell(row=1, column=3).value):
            fails.append(f'{tag} title C1: golden={gw.cell(1,3).value!r} gen={nw.cell(1,3).value!r}')
        else:
            print(f'OK  {tag} title C1')
        gm, nm = cell_map(gw), cell_map(nw)
        diffs = 0
        first = None
        keys = set(gm) | set(nm)
        for k in sorted(keys):
            a, b = gm.get(k, ''), nm.get(k, '')
            if a != b:
                diffs += 1
                if first is None:
                    first = (k, a, b)
        if diffs:
            fails.append(f'{tag} cell diffs={diffs}, first at row{first[0][0]} col{first[0][1]}: golden={first[1]!r} gen={first[2]!r}')
        else:
            print(f'OK  {tag} all cell values + row order ({len(keys)} cells)')
        if gw.freeze_panes != nw.freeze_panes:
            fails.append(f'{tag} freeze: golden={gw.freeze_panes} gen={nw.freeze_panes}')
        if bool(gw.sheet_view.rightToLeft) != bool(nw.sheet_view.rightToLeft):
            fails.append(f'{tag} RTL mismatch')
        if (gw.auto_filter.ref or '') != (nw.auto_filter.ref or ''):
            fails.append(f'{tag} autoFilter: golden={gw.auto_filter.ref} gen={nw.auto_filter.ref}')
        gh = sorted(str(x) for x in gw.merged_cells.ranges)
        nh = sorted(str(x) for x in nw.merged_cells.ranges)
        if gh != nh:
            fails.append(f'{tag} merged: golden={gh} gen={nh}')
        ghc = sorted(c for c, d in gw.column_dimensions.items() if d.hidden)
        nhc = sorted(c for c, d in nw.column_dimensions.items() if d.hidden)
        if ghc != nhc:
            fails.append(f'{tag} hidden cols: golden={ghc} gen={nhc}')
        for c in range(1, gw.max_column + 1):
            gf = gw.cell(2, c).fill.fgColor.rgb
            nf = nw.cell(2, c).fill.fgColor.rgb
            if gf != nf:
                fails.append(f'{tag} header fill col{c}: golden={gf} gen={nf}')
        gcf = sum(len(r) for r in gw.conditional_formatting._cf_rules.values())
        ncf = sum(len(r) for r in nw.conditional_formatting._cf_rules.values())
        if gcf != ncf:
            fails.append(f'{tag} conditional formatting rules: golden={gcf} gen={ncf}')

    print('\n================ RESULT ================')
    if fails:
        print('REGRESSION: FAIL ({} issue(s))'.format(len(fails)))
        for f in fails:
            print('  -', f)
        sys.exit(1)
    print('REGRESSION: PASS  (generated workbook matches golden output)')


if __name__ == '__main__':
    main()