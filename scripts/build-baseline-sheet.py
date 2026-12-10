"""Build the staff baseline workbook for the Go TO Market OS pilot."""
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

OUT = Path(__file__).resolve().parent.parent / 'docs' / 'go-to-market-baseline-sheet.xlsx'
ROWS = 200
HEADERS = [
    ('Row', 6), ('Phase', 11), ('Participant alias', 18), ('Role', 11), ('Task', 34),
    ('Locale', 9), ('Viewport', 11), ('Input', 11), ('Outcome', 12), ('Seconds', 10),
    ('Manual lookups', 14), ('Abandoned draft', 16), ('Support case', 14),
    ('Repeat requests', 15), ('Request or record ID', 24), ('Side effects', 22), ('Notes', 34),
]
TASKS = [
    'Open the saved bookmark and scoped queue',
    'Select the Northwind prospect and two exact sources',
    'Save the reviewed preparation',
    'Reopen preparation and origin in a second authorized session',
    'Clear an unassigned prospect from the queue',
    'Identify the unknown-fit record that needs assessment',
    'Review campaign exclusions and assign a reply',
    'Match the same-name CRM company',
    'Reconcile an acknowledged CRM handoff',
    'Explain the partial shipment and credit',
]
BOLD = Font(bold=True)
HEAD_FILL = PatternFill('solid', fgColor='1F3B2D')
HEAD_FONT = Font(bold=True, color='FFFFFF')


def style_headers(sheet, widths):
    for index, (name, width) in enumerate(widths.items(), start=1):
        cell = sheet.cell(row=1, column=index, value=name)
        cell.font = HEAD_FONT
        cell.fill = HEAD_FILL
        cell.alignment = Alignment(vertical='center', wrap_text=True)
        sheet.column_dimensions[get_column_letter(index)].width = width
    sheet.row_dimensions[1].height = 30
    sheet.freeze_panes = 'A2'


book = Workbook()

instructions = book.active
instructions.title = 'Instructions'
instructions_rows = [
    ('Go TO Market OS pilot — staff baseline and comparison', ''),
    ('', ''),
    ('Run order', ''),
    ('1. Preflight', 'node scripts/pilot-preflight.mjs with the pilot URL, automation bypass, scope and one staging identity. It must print 8/8.'),
    ('2. Baseline', 'Same tasks on the current shell, before the cohort changes. One row per attempt on the Observation log.'),
    ('3. Pilot', 'Same tasks on the pilot shell. Keep the same aliases so the comparison is paired.'),
    ('4. Decision', 'Fill Measures, Incidents and Approvals, then review with the release owner.'),
    ('', ''),
    ('Rules', ''),
    ('Privacy', 'Use participant aliases and record IDs only. Never paste personal data, message bodies or credentials.'),
    ('Eligibility', 'Record a task the participant could not attempt as Ineligible and leave Seconds empty. Ineligible attempts never count against completion.'),
    ('Recovery', 'Record one row per recovery attempt and reference the original request ID in the row it recovered.'),
    ('Queues', 'The Awaiting review, Unassigned prospects and Unknown fit cards each open their own list. Record which list the attempt used in Notes, and the row or record ID for an assignment or assessment.'),
    ('Independence', 'Do not coach. If someone needs help, record it in Notes and count the manual lookup.'),
    ('', ''),
    ('Targets', ''),
    ('Thresholds', 'Agree numeric targets with the pilot lead after the baseline, on the Measures sheet. Until a target is set the verdict stays "Set target".'),
    ('Zero tolerance', 'Wrong-record writes, duplicate side effects, unauthorised disclosures and sends to suppressed recipients must all read zero in Incidents.'),
]
for row in instructions_rows:
    instructions.append(list(row))
instructions['A1'].font = Font(bold=True, size=14)
for label in ('Run order', 'Rules', 'Targets'):
    for cell in instructions['A']:
        if cell.value == label:
            cell.font = BOLD
instructions.column_dimensions['A'].width = 18
instructions.column_dimensions['B'].width = 118
for row in instructions.iter_rows(min_row=2):
    for cell in row:
        cell.alignment = Alignment(vertical='top', wrap_text=True)

log = book.create_sheet('Observation log')
style_headers(log, dict(HEADERS))
# Excel limits inline validation lists to 255 characters. Keep the task labels
# on the log sheet so the dropdown can use a range in every supported Excel version.
for index, task in enumerate(TASKS, start=2):
    log.cell(row=index, column=19, value=task)
log.column_dimensions['S'].hidden = True
lists = {
    'B': '"Baseline,Pilot"',
    'D': '"Operator,Reviewer,Viewer"',
    'E': f'$S$2:$S${len(TASKS) + 1}',
    'F': '"en,zh-HK"',
    'G': '"Desktop,Mobile"',
    'H': '"Keyboard,Mouse,Touch"',
    'I': '"Complete,Incomplete,Ineligible"',
    'L': '"No,Yes"',
}
for column, formula in lists.items():
    validation = DataValidation(type='list', formula1=formula, allow_blank=True)
    validation.error = 'Choose one of the listed values.'
    log.add_data_validation(validation)
    validation.add(f'{column}2:{column}{ROWS + 1}')
for row in range(2, ROWS + 2):
    log.cell(row=row, column=1, value=f'={row - 1}' if False else row - 1)
    log.cell(row=row, column=10).number_format = '0'

measures = book.create_sheet('Measures')
measures_rows = [
    ('Measure', 'Baseline', 'Pilot', 'Agreed target', 'Verdict', 'How it is counted'),
    ('Eligible attempts', None, None, None, None, 'Attempts recorded as Complete or Incomplete; Ineligible is excluded.'),
    ('Completed attempts', None, None, None, None, 'Attempts recorded as Complete.'),
    ('Completion rate', None, None, None, None, 'Completed divided by eligible attempts.'),
    ('Median seconds', None, None, None, None, 'Median of Seconds across completed attempts.'),
    ('Manual lookups', None, None, None, None, 'Sum of Manual lookups.'),
    ('Abandoned drafts', None, None, None, None, 'Attempts marked Yes.'),
    ('Support cases', None, None, None, None, 'Distinct non-empty Support case values.'),
    ('Recovered requests', None, None, None, None, 'Attempts whose Notes name a recovered original request.'),
]
for row in measures_rows:
    measures.append(list(row))
for column in 'ABCDEF':
    measures[f'{column}1'].font = HEAD_FONT
    measures[f'{column}1'].fill = HEAD_FILL
measures.row_dimensions[1].height = 30
measures.freeze_panes = 'A2'
phases = {'B': 'Baseline', 'C': 'Pilot'}
for column, phase in phases.items():
    span = f"'Observation log'!$B$2:$B${ROWS + 1}"
    outcome = f"'Observation log'!$I$2:$I${ROWS + 1}"
    seconds = f"'Observation log'!$J$2:$J${ROWS + 1}"
    lookups = f"'Observation log'!$K$2:$K${ROWS + 1}"
    abandoned = f"'Observation log'!$L$2:$L${ROWS + 1}"
    cases = f"'Observation log'!$M$2:$M${ROWS + 1}"
    notes = f"'Observation log'!$Q$2:$Q${ROWS + 1}"
    helper = 'H' if phase == 'Baseline' else 'I'
    for row in range(2, ROWS + 2):
        measures[f'{helper}{row}'] = (
            f'=IF(AND({span.replace("$B$2:$B$" + str(ROWS + 1), f"$B{row}")}="{phase}",'
            f'{outcome.replace("$I$2:$I$" + str(ROWS + 1), f"$I{row}")}="Complete"),'
            f'{seconds.replace("$J$2:$J$" + str(ROWS + 1), f"$J{row}")},"")'
        )
    measures[f'{column}2'] = f'=COUNTIFS({span},"{phase}",{outcome},"Complete")+COUNTIFS({span},"{phase}",{outcome},"Incomplete")'
    measures[f'{column}3'] = f'=COUNTIFS({span},"{phase}",{outcome},"Complete")'
    measures[f'{column}4'] = f'=IFERROR({column}3/{column}2,"")'
    measures[f'{column}5'] = f'=IFERROR(MEDIAN({helper}2:{helper}{ROWS + 1}),"")'
    measures[f'{column}6'] = f'=SUMIFS({lookups},{span},"{phase}")'
    measures[f'{column}7'] = f'=COUNTIFS({span},"{phase}",{abandoned},"Yes")'
    measures[f'{column}8'] = f'=COUNTIFS({span},"{phase}",{cases},"?*")'
    measures[f'{column}9'] = f'=COUNTIFS({span},"{phase}",{notes},"*recovered*")'
VERDICTS = {
    2: '="—"',
    3: '="—"',
    4: '=IF($D4="","Set target",IF($D4=0,"Review",IF($C4>=$D4,"Met","Gap")))',
    5: '=IF($D5="","Set target",IF($C5<=$D5,"Met","Gap"))',
    6: '=IF($D6="","Set target",IF($C6<=$D6,"Met","Gap"))',
    7: '=IF($D7="","Set target",IF($C7<=$D7,"Met","Gap"))',
    8: '=IF($D8="","Set target",IF($C8<=$D8,"Met","Gap"))',
    9: '=IF($D9="","Set target",IF($C9>=$D9,"Met","Gap"))',
}
for row in range(2, 10):
    measures[f'D{row}'].number_format = '0' if row in (2, 3, 6, 7, 8, 9) else '0.00'
    measures[f'E{row}'] = VERDICTS[row]
measures['B4'].number_format = '0.0%'
measures['C4'].number_format = '0.0%'
measures['D4'].number_format = '0.0%'
for row in (5,):
    measures[f'B{row}'].number_format = '0.0'
    measures[f'C{row}'].number_format = '0.0'
    measures[f'D{row}'].number_format = '0.0'
measures['E4'] = '=IF($D4="","Set target",IF($D4=0,"Review",IF($C4>=$D4,"Met","Gap")))'
measures['E5'] = '=IF($D5="","Set target",IF($C5<=$D5,"Met","Gap"))'
for row in range(2, 10):
    measures[f'E{row}'].alignment = Alignment(horizontal='center')
    measures[f'F{row}'].alignment = Alignment(wrap_text=True, vertical='top')
measures['A10'] = 'Note'
measures['B10'] = ('Blank target cells keep the verdict at "Set target". Completion and recovered requests are higher-is-better; '
                   'median seconds, manual lookups, abandoned drafts and support cases are lower-is-better.')
measures['B10'].alignment = Alignment(wrap_text=True, vertical='top')
measures.merge_cells('B10:F10')
measures.row_dimensions[10].height = 45
for column, width in {'A': 24, 'B': 14, 'C': 14, 'D': 14, 'E': 12, 'F': 62, 'H': 10, 'I': 10}.items():
    measures.column_dimensions[column].width = width


incidents = book.create_sheet('Incidents')
incident_rows = [
    ('Incident type', 'Attempts exposed', 'Observed count', 'Must stay', 'Evidence reference', 'Owner'),
    ('Wrong-record write', None, None, 0, None, None),
    ('Duplicate side effect', None, None, 0, None, None),
    ('Unauthorised disclosure', None, None, 0, None, None),
    ('Send to a suppressed recipient', None, None, 0, None, None),
]
for row in incident_rows:
    incidents.append(list(row))
for cell in incidents[1]:
    cell.font = HEAD_FONT
    cell.fill = HEAD_FILL
incidents.freeze_panes = 'A2'
incidents['G2'] = '=IF(COUNTIF(C2:C5,">0")=0,"No observed incident","Stop: review before any widening")'
incidents['G2'].font = BOLD
for column, width in {'A': 30, 'B': 16, 'C': 15, 'D': 9, 'E': 40, 'F': 22, 'G': 46}.items():
    incidents.column_dimensions[column].width = width

approvals = book.create_sheet('Approvals')
approval_rows = [
    ('Decision', 'Value to record', 'Recorded by', 'Date'),
    ('Hosted target and release identity', 'Pilot URL and deployed commit or deployment ID', None, None),
    ('Pilot workspace and business unit', 'GTM Northwind Pilot / Northwind Exports', None, None),
    ('Role participants', 'Operator, reviewer and viewer aliases', None, None),
    ('Release owner', None, None, None),
    ('Rollback owner', None, None, None),
    ('Preflight result', '8/8 checks passed', None, None),
    ('Agreed thresholds', 'Copied from Measures', None, None),
    ('Outstanding issues and owners', None, None, None),
    ('Cohort decision', 'Widen, hold or roll back', None, None),
]
for row in approval_rows:
    approvals.append(list(row))
for cell in approvals[1]:
    cell.font = HEAD_FONT
    cell.fill = HEAD_FILL
approvals.freeze_panes = 'A2'
for column, width in {'A': 38, 'B': 52, 'C': 20, 'D': 14}.items():
    approvals.column_dimensions[column].width = width

measures['H1'] = 'Seconds (Baseline)'; measures['I1'] = 'Seconds (Pilot)'
for cell in (measures['H1'], measures['I1']):
    cell.font = HEAD_FONT
    cell.fill = HEAD_FILL
measures.column_dimensions.group('H','I', hidden=True)

book.save(OUT)
print('wrote', OUT, OUT.stat().st_size, 'bytes')
