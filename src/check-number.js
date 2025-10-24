#!/usr/bin/env node

//
// WhatsApp number verification script using 2Chat's public API
// 
// Author: 2Chat Team <support@2chat.co>
// More information at:
//     - https://github.com/2ChatCo/whatsapp-number-checker
//     - https://developers.2chat.co/docs/API/WhatsApp/check-number
//  
//

const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const fs = require('fs');
const csv = require('csv-parser');
const axios = require('axios');
const path = require('path');
const csvWriter = require('csv-write-stream');

require('dotenv').config({ path: path.resolve(__dirname, '.env') });

const args = yargs(hideBin(process.argv))
    .option('input-file',
        {
            alias: 'in',
            type: 'string',
            description: 'Input file containing the list of numbers you want to verify'
        }
    )
    .option('output-file',
        {
            alias: 'out',
            type: 'string',
            description: 'Output file where the script will append the result of each number verification'
        }
    )
    .option('source-number',
        {
            alias: 'number',
            type: 'string',
            description: 'The number connected to 2Chat you want to use to run this script and perform the number verifications'
        }
    )
    .demandOption('input-file')
    .demandOption('output-file')
    .demandOption('source-number')
    .argv;

function sleep(time) {
    return new Promise(resolve => setTimeout(resolve, time));
} 

async function main() {
    if (!fs.existsSync(args.in)) {
        throw new Error(`Input file [${args.in}] couldn't be found`);
    }

    if (!fs.existsSync(".env")) {
        throw new Error(`Environment file [.env] couldn't be found`);
    }

    if (!process.env.API_KEY) {
        throw new Error(`API_KEY entry is missing in .env file`);
    }

    const numbersToCheck    = [];
    let outputWriter        = null;

    if (!fs.existsSync(args.out)) {
        outputWriter = csvWriter({ headers: ["phone_number", "place_name", "on_whatsapp", "json_number_information", "json_whatsapp_information"]});
    }
    else {
        outputWriter = csvWriter({sendHeaders: false});
    }

    fs.createReadStream(args.in)
        .pipe(csv({headers: false, skipLines: 1}))
        .on('data', async (row) => {

            //
            // column 0 must always be the phone number
            // column 1 optionally holds a place name or owner label
            //
            const phoneNumber = (row[0] || '').trim();
            const placeName = (row[1] || '').trim();
            
            if (!phoneNumber)
                return;

            numbersToCheck.push({ phoneNumber, placeName });
        })
        .on('end', async () => {
            try {
                console.log('CSV file successfully processed. Will check numbers now');
                
                outputWriter.pipe(fs.createWriteStream(args.out, { flags: 'a' }));

                for (const item of numbersToCheck) {
                    await verifyNumberAndSave(item.phoneNumber, item.placeName, outputWriter);

                    //
                    // we wait 5 seconds to respect the API limits or the request will fail
                    //
                    await sleep(5000);
                }
            }
            catch (e) {
                console.error(e);
            }
            finally {
                outputWriter.end();
            }

        }); 
}

async function verifyNumberAndSave(numberToVerify, placeName, csvWriter, attempt = 1) {
    console.log(`Trying to verify number=[${numberToVerify}] (place=[${placeName || ''}]) using source=[${args.number}]`);

    const config = {
        method: 'GET',
        url:    `https://api.p.2chat.io/open/whatsapp/check-number/${args.number}/${numberToVerify}`,
        headers: {
            'X-User-API-Key': process.env.API_KEY,
            'User-Agent': '2Chat Bulk Verifier'
        }
    };

    try {
        const response = await axios(config);
        const result = response.data;

        console.log(`${numberToVerify}:`, result);

        csvWriter.write({
            phone_number: numberToVerify,
            place_name: placeName || '',
            on_whatsapp: result?.on_whatsapp,
            json_number_information: JSON.stringify(result?.number),
            json_whatsapp_information: JSON.stringify(result?.whatsapp_info),
        });
    } catch (error) {
        try {
            const status = error?.response?.status;
            if (!status) {
                console.error(error);
            } else {
                console.error(`API error: status=[${status}] reason=[${error.response?.statusText}] :`, error.response?.data);

                // Fatal errors
                if (status === 401 || status === 402 || status === 404) {
                    process.exit(-1);
                }

                // Busy / rate-limited: backoff and retry up to 3 times
                if (status === 486 || status === 429) {
                    const backoffMs = 15000 * attempt; // 15s, 30s, 45s
                    console.log(`Source busy/rate-limited (status=${status}). Waiting ${Math.floor(backoffMs / 1000)}s and retrying (attempt ${attempt}/3)...`);
                    await sleep(backoffMs);
                    if (attempt < 3) {
                        return await verifyNumberAndSave(numberToVerify, placeName, csvWriter, attempt + 1);
                    }
                }

                console.log(`Checking number=${numberToVerify} failed after ${attempt} attempt(s).`);
            }
        } catch (e) {
            console.error(e);
        }

        // Write an empty row to preserve input-output mapping
        try {
            csvWriter.write({
                phone_number: numberToVerify,
                place_name: placeName || '',
                on_whatsapp: '',
                json_number_information: '',
                json_whatsapp_information: '',
            });
        } catch (e) {
            console.error(e);
        }
    }
}

main();
