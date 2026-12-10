"""Order and finance facts from one disposable, read-only operational feed."""
from collections import defaultdict
from datetime import date
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

Currency = Literal['SGD', 'USD']
Key = Annotated[str, Field(pattern=r'^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$')]
# Keep the maximum aggregate across the bounded fixture below JavaScript's safe integer limit.
Amount = Annotated[int, Field(ge=0, le=10**10)]
Quantity = Annotated[int, Field(ge=0, le=10**8)]


class Fact(BaseModel):
    model_config = ConfigDict(extra='forbid')


class Document(Fact):
    external_id: Key
    date: date
    source_at: AwareDatetime


class OrderLine(Fact):
    line: Key
    sku: str
    unit: str
    ordered: Quantity
    cancelled: Quantity = 0
    booked_minor: Amount


class Order(Document):
    currency: Currency
    lines: list[OrderLine] = Field(min_length=1, max_length=100)


class ShipmentLine(Fact):
    order_line: Key
    quantity: Quantity


class Shipment(Document):
    order: Key
    lines: list[ShipmentLine] = Field(min_length=1, max_length=100)


class InvoiceLine(Fact):
    order_line: Key
    amount_minor: Amount


class Invoice(Document):
    order: Key
    currency: Currency
    lines: list[InvoiceLine] = Field(min_length=1, max_length=100)


class Credit(Invoice):
    invoice: Key


class Payment(Document):
    invoice: Key
    currency: Currency
    amount_minor: Amount


class Forecast(Document):
    currency: Currency
    amount_minor: Amount


class Snapshot(Fact):
    business_date: date
    orders: list[Order] = Field(max_length=100)
    shipments: list[Shipment] = Field(max_length=100)
    invoices: list[Invoice] = Field(max_length=100)
    credits: list[Credit] = Field(max_length=100)
    payments: list[Payment] = Field(max_length=100)
    forecasts: list[Forecast] = Field(max_length=100)

    @model_validator(mode='after')
    def valid_references(self):
        for kind in DOCUMENT_KINDS:
            records = getattr(self, kind)
            if len({doc.external_id for doc in records}) != len(records):
                raise ValueError(f'duplicate document ID in {kind}')
            if kind != 'forecasts' and any(doc.date > self.business_date for doc in records):
                raise ValueError('posted document falls after the snapshot business date')
        orders = {order.external_id: order for order in self.orders}
        invoices = {invoice.external_id: invoice for invoice in self.invoices}
        lines = {(order.external_id, line.line): line for order in self.orders for line in order.lines}
        if len(lines) != sum(len(order.lines) for order in self.orders):
            raise ValueError('duplicate order line ID')
        fulfilled = defaultdict(int)
        credited = defaultdict(int)
        invoice_lines = {(invoice.external_id, row.order_line): row.amount_minor for invoice in self.invoices for row in invoice.lines}
        for record in [*self.shipments, *self.invoices, *self.credits]:
            order = orders.get(record.order)
            if order is None or (not isinstance(record, Shipment) and record.currency != order.currency):
                raise ValueError('document does not match its order and currency')
            if record.date < order.date or len({row.order_line for row in record.lines}) != len(record.lines):
                raise ValueError('invalid source document date or duplicate allocation')
            if isinstance(record, Credit):
                invoice = invoices.get(record.invoice)
                if invoice is None or invoice.order != record.order or record.date < invoice.date:
                    raise ValueError('credit does not match its invoice')
            for row in record.lines:
                if (record.order, row.order_line) not in lines:
                    raise ValueError('document references an unknown order line')
                if isinstance(record, Shipment):
                    fulfilled[record.order, row.order_line] += row.quantity
                if isinstance(record, Credit):
                    key = (record.invoice, row.order_line)
                    credited[key] += row.amount_minor
                    if key not in invoice_lines or credited[key] > invoice_lines[key]:
                        raise ValueError('credit exceeds the original invoice line')
        for key, line in lines.items():
            if fulfilled[key] + line.cancelled > line.ordered:
                raise ValueError('fulfilled and cancelled quantities exceed the order line')
        for payment in self.payments:
            invoice = invoices.get(payment.invoice)
            if invoice is None or invoice.currency != payment.currency or payment.date < invoice.date:
                raise ValueError('payment does not match its invoice and currency')
        return self


DOCUMENT_KINDS = ('orders', 'shipments', 'invoices', 'credits', 'payments', 'forecasts')


def reconcile(snapshot, start, end):
    """Period activity by original currency and cumulative balances at source confirmation."""
    totals = defaultdict(lambda: dict(forecast=0, booked=0, invoiced=0, credited=0, collected=0))
    balances = defaultdict(int)
    fulfilled = defaultdict(int)
    invoice_orders = {row.external_id: row.order for row in snapshot.invoices}
    for kind in DOCUMENT_KINDS:
        for doc in getattr(snapshot, kind):
            if isinstance(doc, Shipment):
                for line in doc.lines:
                    fulfilled[doc.order, line.order_line] += line.quantity
                continue
            if isinstance(doc, Order):
                field, amount = 'booked', sum(row.booked_minor for row in doc.lines)
            elif isinstance(doc, Credit):
                field, amount = 'credited', sum(row.amount_minor for row in doc.lines)
                balances[doc.order] -= amount
            elif isinstance(doc, Invoice):
                field, amount = 'invoiced', sum(row.amount_minor for row in doc.lines)
                balances[doc.order] += amount
            elif isinstance(doc, Payment):
                field, amount = 'collected', doc.amount_minor
                balances[invoice_orders[doc.invoice]] -= amount
            else:
                field, amount = 'forecast', doc.amount_minor
            if start <= doc.date < end:
                totals[doc.currency][field] += amount
    return {
        'totals': [{'currency': currency, **values, 'net_invoiced': values['invoiced'] - values['credited']}
                   for currency, values in sorted(totals.items())],
        'orders': [{'id': order.external_id, 'currency': order.currency, 'balance_minor': balances[order.external_id],
                    'lines': [{**line.model_dump(), 'fulfilled': fulfilled[order.external_id, line.line],
                               'outstanding': line.ordered - line.cancelled - fulfilled[order.external_id, line.line]}
                              for line in order.lines]} for order in snapshot.orders],
    }
