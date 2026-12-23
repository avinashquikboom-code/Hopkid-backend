/** Reference geography dataset for dependent Country -> State -> City dropdowns (with Indian GST state codes). */
const GEO_DATA = [
  {
    name: 'India',
    code: 'IN',
    states: [
      { name: 'Andhra Pradesh', stateCode: '37', cities: ['Visakhapatnam', 'Vijayawada', 'Guntur', 'Nellore', 'Tirupati', 'Kurnool', 'Rajahmundry'] },
      { name: 'Arunachal Pradesh', stateCode: '12', cities: ['Itanagar', 'Naharlagun', 'Pasighat', 'Tawang'] },
      { name: 'Assam', stateCode: '18', cities: ['Guwahati', 'Silchar', 'Dibrugarh', 'Jorhat', 'Tezpur', 'Nagaon'] },
      { name: 'Bihar', stateCode: '10', cities: ['Patna', 'Gaya', 'Bhagalpur', 'Muzaffarpur', 'Darbhanga', 'Purnia'] },
      { name: 'Chhattisgarh', stateCode: '22', cities: ['Raipur', 'Bhilai', 'Bilaspur', 'Korba', 'Durg', 'Rajnandgaon'] },
      { name: 'Goa', stateCode: '30', cities: ['Panaji', 'Margao', 'Vasco da Gama', 'Mapusa', 'Ponda'] },
      { name: 'Gujarat', stateCode: '24', cities: ['Ahmedabad', 'Surat', 'Vadodara', 'Rajkot', 'Bhavnagar', 'Jamnagar', 'Gandhinagar', 'Anand', 'Navsari', 'Vapi', 'Mehsana', 'Bharuch'] },
      { name: 'Haryana', stateCode: '06', cities: ['Gurugram', 'Faridabad', 'Panipat', 'Ambala', 'Karnal', 'Hisar', 'Rohtak', 'Sonipat'] },
      { name: 'Himachal Pradesh', stateCode: '02', cities: ['Shimla', 'Dharamshala', 'Solan', 'Mandi', 'Kullu', 'Manali'] },
      { name: 'Jharkhand', stateCode: '20', cities: ['Ranchi', 'Jamshedpur', 'Dhanbad', 'Bokaro', 'Hazaribagh', 'Deoghar'] },
      { name: 'Karnataka', stateCode: '29', cities: ['Bengaluru', 'Mysuru', 'Mangaluru', 'Hubballi', 'Belagavi', 'Kalaburagi', 'Udupi', 'Tumakuru'] },
      { name: 'Kerala', stateCode: '32', cities: ['Kochi', 'Thiruvananthapuram', 'Kozhikode', 'Thrissur', 'Kollam', 'Kannur', 'Alappuzha'] },
      { name: 'Madhya Pradesh', stateCode: '23', cities: ['Indore', 'Bhopal', 'Jabalpur', 'Gwalior', 'Ujjain', 'Sagar', 'Ratlam', 'Dewas'] },
      { name: 'Maharashtra', stateCode: '27', cities: ['Mumbai', 'Pune', 'Nagpur', 'Nashik', 'Thane', 'Navi Mumbai', 'Aurangabad', 'Solapur', 'Kolhapur', 'Amravati', 'Jalgaon', 'Satara', 'Sangli'] },
      { name: 'Manipur', stateCode: '14', cities: ['Imphal', 'Thoubal', 'Bishnupur'] },
      { name: 'Meghalaya', stateCode: '17', cities: ['Shillong', 'Tura', 'Jowai'] },
      { name: 'Mizoram', stateCode: '15', cities: ['Aizawl', 'Lunglei', 'Champhai'] },
      { name: 'Nagaland', stateCode: '13', cities: ['Kohima', 'Dimapur', 'Mokokchung'] },
      { name: 'Odisha', stateCode: '21', cities: ['Bhubaneswar', 'Cuttack', 'Rourkela', 'Berhampur', 'Sambalpur', 'Puri'] },
      { name: 'Punjab', stateCode: '03', cities: ['Ludhiana', 'Amritsar', 'Jalandhar', 'Patiala', 'Bathinda', 'Mohali', 'Pathankot'] },
      { name: 'Rajasthan', stateCode: '08', cities: ['Jaipur', 'Jodhpur', 'Udaipur', 'Kota', 'Ajmer', 'Bikaner', 'Alwar', 'Bhilwara'] },
      { name: 'Sikkim', stateCode: '11', cities: ['Gangtok', 'Namchi', 'Pelling'] },
      { name: 'Tamil Nadu', stateCode: '33', cities: ['Chennai', 'Coimbatore', 'Madurai', 'Tiruchirappalli', 'Salem', 'Erode', 'Vellore', 'Tiruppur'] },
      { name: 'Telangana', stateCode: '36', cities: ['Hyderabad', 'Warangal', 'Nizamabad', 'Karimnagar', 'Khammam', 'Secunderabad'] },
      { name: 'Tripura', stateCode: '16', cities: ['Agartala', 'Udaipur', 'Dharmanagar'] },
      { name: 'Uttar Pradesh', stateCode: '09', cities: ['Lucknow', 'Kanpur', 'Noida', 'Greater Noida', 'Ghaziabad', 'Agra', 'Varanasi', 'Prayagraj', 'Meerut', 'Bareilly', 'Aligarh'] },
      { name: 'Uttarakhand', stateCode: '05', cities: ['Dehradun', 'Haridwar', 'Roorkee', 'Haldwani', 'Nainital', 'Rishikesh'] },
      { name: 'West Bengal', stateCode: '19', cities: ['Kolkata', 'Howrah', 'Siliguri', 'Durgapur', 'Asansol', 'Kharagpur'] },
      // Union Territories
      { name: 'Andaman and Nicobar Islands', stateCode: '35', cities: ['Port Blair', 'Diglipur'] },
      { name: 'Chandigarh', stateCode: '04', cities: ['Chandigarh'] },
      { name: 'Dadra and Nagar Haveli and Daman and Diu', stateCode: '26', cities: ['Daman', 'Silvassa', 'Diu'] },
      { name: 'Delhi', stateCode: '07', cities: ['New Delhi', 'Central Delhi', 'South Delhi', 'North Delhi', 'East Delhi', 'West Delhi'] },
      { name: 'Jammu and Kashmir', stateCode: '01', cities: ['Srinagar', 'Jammu', 'Anantnag', 'Udhampur'] },
      { name: 'Ladakh', stateCode: '38', cities: ['Leh', 'Kargil'] },
      { name: 'Lakshadweep', stateCode: '31', cities: ['Kavaratti'] },
      { name: 'Puducherry', stateCode: '34', cities: ['Puducherry', 'Karaikal', 'Mahe', 'Yanam'] },
    ],
  },
  {
    name: 'United Arab Emirates',
    code: 'AE',
    states: [
      { name: 'Dubai', stateCode: 'DXB', cities: ['Dubai', 'Deira', 'Jebel Ali'] },
      { name: 'Abu Dhabi', stateCode: 'AUH', cities: ['Abu Dhabi', 'Al Ain'] },
      { name: 'Sharjah', stateCode: 'SHJ', cities: ['Sharjah', 'Khor Fakkan'] },
    ],
  },
  {
    name: 'United States',
    code: 'US',
    states: [
      { name: 'California', stateCode: 'CA', cities: ['Los Angeles', 'San Francisco', 'San Diego', 'San Jose'] },
      { name: 'New York', stateCode: 'NY', cities: ['New York City', 'Buffalo', 'Rochester', 'Albany'] },
      { name: 'Texas', stateCode: 'TX', cities: ['Houston', 'Dallas', 'Austin', 'San Antonio'] },
    ],
  },
  {
    name: 'United Kingdom',
    code: 'GB',
    states: [
      { name: 'England', stateCode: 'ENG', cities: ['London', 'Manchester', 'Birmingham', 'Leeds'] },
      { name: 'Scotland', stateCode: 'SCT', cities: ['Edinburgh', 'Glasgow', 'Aberdeen'] },
    ],
  },
  {
    name: 'Singapore',
    code: 'SG',
    states: [
      { name: 'Central Region', stateCode: 'SG-01', cities: ['Singapore'] },
    ],
  },
];

const listCountries = () => GEO_DATA.map(({ name, code }) => ({ name, code }));

const listStates = (countryName) => {
  const country = GEO_DATA.find((c) => c.name.toLowerCase() === String(countryName || '').trim().toLowerCase() || c.code.toLowerCase() === String(countryName || '').trim().toLowerCase());
  if (!country) return [];
  return country.states.map(({ name, stateCode }) => ({ name, stateCode }));
};

const listCities = (countryName, stateName) => {
  const country = GEO_DATA.find((c) => c.name.toLowerCase() === String(countryName || '').trim().toLowerCase() || c.code.toLowerCase() === String(countryName || '').trim().toLowerCase());
  if (!country) return [];
  const state = country.states.find((s) => s.name.toLowerCase() === String(stateName || '').trim().toLowerCase() || s.stateCode.toLowerCase() === String(stateName || '').trim().toLowerCase());
  return state ? state.cities.map((name) => ({ name })) : [];
};

module.exports = { listCountries, listStates, listCities };
