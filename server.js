const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());
app.use(express.json());

// PMS domain patterns to search for
const PMS_PATTERNS = {
  appfolio: ['appfolio.com', 'appfolio.com/connect', 'appfolio.com/portal'],
  realpage: ['realpage.com', 'mylevelliving.com', 'myrealpage.com'],
  rentcafe: ['rentcafe.com', 'rentcafe.com/apply', 'rentcafe.com/apartments'],
  yardi: ['yardi.com', 'rentcafe.com', 'yardirentcafe.com'],
  entrata: ['entrata.com', 'residentportal.com', 'entrata.com/residents']
};

// Function to get coordinates from zip code using FREE Nominatim (OpenStreetMap)
async function getCoordinatesFromZip(zipCode) {
  try {
    const response = await axios.get(
      `https://nominatim.openstreetmap.org/search`,
      {
        params: {
          postalcode: zipCode,
          country: 'US',
          format: 'json'
        },
        headers: {
          'User-Agent': 'PMS-Search-Tool/1.0'
        }
      }
    );

    if (response.data && response.data.length > 0) {
      return {
        lat: parseFloat(response.data[0].lat),
        lng: parseFloat(response.data[0].lon),
        city: response.data[0].address?.city || response.data[0].address?.town || '',
        state: response.data[0].address?.state || ''
      };
    }
    throw new Error('Zip code not found');
  } catch (error) {
    console.error('Geocoding error:', error.message);
    throw error;
  }
}

// Function to scrape Apartments.com for properties
async function scrapeApartmentsCom(city, state) {
  try {
    const searchCity = city.toLowerCase().replace(/\s+/g, '-');
    const searchState = state.toLowerCase();
    const url = `https://www.apartments.com/${searchCity}-${searchState}/`;
    
    console.log(`Scraping: ${url}`);

    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
      },
      timeout: 10000
    });

    const $ = cheerio.load(response.data);
    const properties = [];

    // Look for property listings
    $('.placard, .property-information').each((i, elem) => {
      const $elem = $(elem);
      const name = $elem.find('.property-title, .js-placardTitle').text().trim();
      const link = $elem.find('a').first().attr('href');
      
      if (name && link) {
        properties.push({
          name: name,
          listingUrl: link.startsWith('http') ? link : `https://www.apartments.com${link}`
        });
      }
    });

    return properties;
  } catch (error) {
    console.error('Apartments.com scraping error:', error.message);
    return [];
  }
}

// Function to get property details and website from listing page
async function getPropertyWebsite(listingUrl) {
  try {
    const response = await axios.get(listingUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      timeout: 10000
    });

    const $ = cheerio.load(response.data);
    
    // Look for website links
    let website = null;
    
    // Check for external website links
    $('a').each((i, elem) => {
      const href = $(elem).attr('href');
      const text = $(elem).text().toLowerCase();
      
      if (href && (text.includes('website') || text.includes('visit') || 
          $(elem).hasClass('website') || $(elem).attr('id')?.includes('website'))) {
        if (!href.includes('apartments.com') && href.startsWith('http')) {
          website = href;
          return false; // break loop
        }
      }
    });

    // If no website link found, try to extract from contact info
    if (!website) {
      const contactText = $('.contactInfo, .contact-info, .property-info').text();
      const urlMatch = contactText.match(/https?:\/\/[^\s]+/);
      if (urlMatch) {
        website = urlMatch[0];
      }
    }

    return website;
  } catch (error) {
    console.error(`Error getting website from ${listingUrl}:`, error.message);
    return null;
  }
}

// Function to check website for PMS usage
async function checkWebsiteForPMS(url, pmsType) {
  if (!url) return null;

  try {
    const response = await axios.get(url, {
      timeout: 10000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      maxRedirects: 5
    });

    const $ = cheerio.load(response.data);
    const patterns = PMS_PATTERNS[pmsType];

    // Check all links on the page
    const links = [];
    $('a').each((i, elem) => {
      const href = $(elem).attr('href');
      if (href) {
        links.push(href.toLowerCase());
      }
    });

    // Also check for iframes (resident portals are often in iframes)
    $('iframe').each((i, elem) => {
      const src = $(elem).attr('src');
      if (src) {
        links.push(src.toLowerCase());
      }
    });

    // Check if any link contains PMS patterns
    for (const pattern of patterns) {
      for (const link of links) {
        if (link.includes(pattern)) {
          let pmsUrl = link;
          if (!pmsUrl.startsWith('http')) {
            pmsUrl = `https://${link}`;
          }
          return pmsUrl;
        }
      }
    }

    return null;
  } catch (error) {
    console.error(`Error checking ${url}:`, error.message);
    return null;
  }
}

// Alternative: Search using free property listing aggregators
async function searchRentCom(city, state) {
  try {
    const searchCity = city.toLowerCase().replace(/\s+/g, '-');
    const url = `https://www.rent.com/${state.toLowerCase()}/${searchCity}/apartments`;
    
    console.log(`Scraping Rent.com: ${url}`);

    const response = await axios.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
      },
      timeout: 10000
    });

    const $ = cheerio.load(response.data);
    const properties = [];

    $('.listing-item, .property-card').each((i, elem) => {
      const $elem = $(elem);
      const name = $elem.find('.listing-name, .property-name, h2, h3').first().text().trim();
      const link = $elem.find('a').first().attr('href');
      
      if (name && link) {
        properties.push({
          name: name,
          listingUrl: link.startsWith('http') ? link : `https://www.rent.com${link}`
        });
      }
    });

    return properties;
  } catch (error) {
    console.error('Rent.com scraping error:', error.message);
    return [];
  }
}

// Main search endpoint
app.post('/api/search-pms', async (req, res) => {
  try {
    const { pms, zipCode, radius } = req.body;

    if (!pms || !zipCode) {
      return res.status(400).json({ error: 'Missing required parameters' });
    }

    console.log(`\n🔍 Searching for ${pms} properties near ${zipCode}...`);

    // Step 1: Get coordinates from zip code (FREE)
    const location = await getCoordinatesFromZip(zipCode);
    console.log(`📍 Location: ${location.city}, ${location.state}`);

    // Step 2: Scrape property listing sites (FREE)
    console.log('📋 Searching property listing sites...');
    
    let allProperties = [];
    
    // Try Apartments.com
    const apartmentsComResults = await scrapeApartmentsCom(location.city, location.state);
    allProperties = allProperties.concat(apartmentsComResults);
    console.log(`  ✓ Apartments.com: Found ${apartmentsComResults.length} properties`);
    
    // Try Rent.com
    const rentComResults = await searchRentCom(location.city, location.state);
    allProperties = allProperties.concat(rentComResults);
    console.log(`  ✓ Rent.com: Found ${rentComResults.length} properties`);

    if (allProperties.length === 0) {
      return res.json({
        success: true,
        count: 0,
        results: [],
        message: 'No properties found in this area. Try a different zip code.'
      });
    }

    console.log(`📊 Total properties to check: ${allProperties.length}`);

    // Step 3: Check each property for PMS usage
    const results = [];
    const maxToCheck = Math.min(allProperties.length, 20); // Limit to prevent timeout

    for (let i = 0; i < maxToCheck; i++) {
      const property = allProperties[i];
      console.log(`\n🏢 Checking ${i + 1}/${maxToCheck}: ${property.name}...`);
      
      // Get property's website from listing page
      const website = await getPropertyWebsite(property.listingUrl);
      
      if (website) {
        console.log(`  📎 Website found: ${website}`);
        
        // Check if website uses the selected PMS
        const pmsUrl = await checkWebsiteForPMS(website, pms);
        
        if (pmsUrl) {
          let mainWebsite = website;
          try {
            const urlObj = new URL(website);
            mainWebsite = urlObj.hostname.replace('www.', '');
          } catch (e) {
            // Keep original if URL parsing fails
          }

          results.push({
            pmsUrl: pmsUrl,
            companyName: property.name,
            mainWebsite: mainWebsite
          });

          console.log(`  ✅ FOUND: Uses ${pms}!`);
        } else {
          console.log(`  ❌ No ${pms} detected`);
        }
      } else {
        console.log(`  ⚠️  No website found`);
      }

      // Small delay to be respectful to servers
      await new Promise(resolve => setTimeout(resolve, 500));
    }

    console.log(`\n🎉 Search complete! Found ${results.length} properties using ${pms}`);

    res.json({
      success: true,
      count: results.length,
      results: results,
      searchedProperties: maxToCheck
    });

  } catch (error) {
    console.error('❌ Search error:', error.message);
    res.status(500).json({ 
      error: 'Search failed', 
      message: error.message 
    });
  }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'OK', 
    version: 'FREE',
    timestamp: new Date().toISOString() 
  });
});

app.listen(PORT, () => {
  console.log(`\n🚀 PMS Search API (FREE VERSION) running on port ${PORT}`);
  console.log(`💰 No API keys required!`);
  console.log(`📍 Using OpenStreetMap for geocoding`);
  console.log(`🏢 Scraping public property listing sites`);
  console.log(`\nReady to search!\n`);
});
