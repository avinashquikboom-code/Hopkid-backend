/**
 * How the commission of one sold line is found, as pieces of SQL. The commission pages, the payroll and
 * the sales reports all use these, so that they can never show different amounts for the same line.
 *
 * A line belongs to the person who is named on it (sold_by_id), and otherwise to the salesperson of
 * the bill, who can still be changed after the sale.
 *
 * The rate of a line is the first of: the HR rate of its sub category, then what the CRM has on the
 * variant, the product, the sub category and the category, then the rate of the salesperson and
 * the default of the HR settings.
 */
const array = (value) => `jsonb_array_elements(CASE WHEN jsonb_typeof(${value}) = 'array' THEN ${value} ELSE '[]'::jsonb END)`;
const num = (value) => `(CASE WHEN ${value} ~ '^-?[0-9]+([.][0-9]+)?$' THEN (${value})::numeric END)`;
const int = (value) => `(CASE WHEN ${value} ~ '^[0-9]{1,9}$' THEN (${value})::int END)`;

/** Who sold a line of a bill. */
const sellerOf = (line, bill = 'i') => `COALESCE(${int(`${line}->>'sold_by_id'`)}, ${bill}.salesman_id, ${int(`${line}->>'salesman_id'`)})`;
/** Who sold goods (e) that came back from the bill i. A person named on the line itself comes first. */
const RETURN_SELLER = `COALESCE((SELECT ${sellerOf('o')} FROM ${array('i.items')} o WHERE COALESCE(o->>'variant_id', o->>'item_code') = COALESCE(e->>'variant_id', e->>'item_code') LIMIT 1), i.salesman_id)`;

/** What a line n needs for its rate. n has employee_id, variant_id, branch_id and sold_day, the day of the original bill,
 * and for SQL_BASE amount and tax_rate, the GST in percent that is inside the price. */
const RATE_JOINS = `
  LEFT JOIN "CrmEmployee" s ON s.id = n.employee_id
  LEFT JOIN "CrmVariant" v ON v.id = n.variant_id
  LEFT JOIN "CrmProduct" p ON p.id = v.product_id
  LEFT JOIN "CrmMasterRecord" sc ON sc.id = p.sub_category_id AND sc.collection = 'sub-categories'
  LEFT JOIN "CrmMasterRecord" c ON c.id = p.category_id AND c.collection = 'categories'
  LEFT JOIN LATERAL (
    SELECT r.type, r.rate, r.before_tax FROM "HrCommissionRate" r
    WHERE r.active AND r.sub_category_id = p.sub_category_id AND r.from_day <= n.sold_day AND (r.branch_id IS NULL OR r.branch_id = n.branch_id)
    ORDER BY (r.branch_id IS NOT NULL) DESC, r.from_day DESC, r.id DESC LIMIT 1
  ) h ON true`;
const SQL_RATE_TYPE = `COALESCE(h.type, 'PERCENT')`;
/** $4 is the default rate of the HR settings. */
const SQL_RATE = `COALESCE(h.rate::numeric, NULLIF(v.commission_percent, 0)::numeric, NULLIF(p.commission_percent, 0)::numeric, NULLIF(${num("COALESCE(sc.data->>'commission', sc.data->>'commission_percent')")}, 0), NULLIF(${num("c.data->>'commission'")}, 0),
                  NULLIF(s."commissionPercentage", 0)::numeric, $4::numeric)`;
/** The amount that a percentage counts on. Only an HR rate can leave the GST out. */
const SQL_BEFORE_TAX = `COALESCE(h.before_tax, false)`;
const baseOf = (amount, tax = 'n.tax_rate') => `(CASE WHEN ${SQL_BEFORE_TAX} THEN ${amount} / (1 + COALESCE(${tax}, 0)::numeric / 100) ELSE ${amount} END)`;
const commissionOf = (type, rate, qty = 'qty', amount = 'amount') => `ROUND(CASE WHEN ${type} = 'FIXED' THEN ${qty} * ${rate} ELSE ${amount} * ${rate} / 100 END, 2)`;

module.exports = { array, num, int, sellerOf, RETURN_SELLER, RATE_JOINS, SQL_RATE_TYPE, SQL_RATE, SQL_BEFORE_TAX, baseOf, commissionOf };
